import {create} from 'zustand';
import {Events} from '@wailsio/runtime';
import {
    ApplyUpdate,
    CancelUpdateDownload,
    CheckUpdate,
    DownloadUpdate,
    GetUpdateStatus,
} from '../../bindings/kugit/internal/service/reposervice';
import {UpdateInfo} from '../../bindings/kugit/internal/updater/models';

// 后端事件推送与 GetUpdateStatus 返回的都是纯 JSON（不是绑定类实例），
// 所以这里用本地接口描述权威状态行的形状；UI 一律渲染这份数据，
// 绝不依赖本会话的事件变量（否则关掉弹窗再打开就会"失忆"）。
export interface UpdateInfoData {
    version: string;
    url: string;
    sha256: string;
    sig: string;
    releaseNotes: string;
    mandatory: boolean;
    size: number;
}

export type UpdatePhase = 'idle' | 'checked' | 'downloading' | 'ready' | 'failed';

export interface UpdateStatusData {
    status: UpdatePhase;
    current?: string;
    latest?: string;
    localPath?: string;
    error?: string;
    written?: number;
    total?: number;
    info?: UpdateInfoData | null;
}

interface UpdateStore {
    status: UpdatePhase;
    current: string;
    latest: string;
    localPath: string;
    error: string;
    written: number;
    total: number;
    info: UpdateInfoData | null;

    modalOpen: boolean;
    checking: boolean;
    applying: boolean;
    applyError: string;
    checkError: string;

    setModalOpen: (open: boolean) => void;
    refresh: () => Promise<void>;
    init: () => () => void;
    checkNow: () => Promise<void>;
    silentCheck: () => Promise<void>;
    download: () => Promise<void>;
    cancel: () => Promise<void>;
    apply: () => Promise<void>;
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const useUpdateStore = create<UpdateStore>()((set, get) => {
    // 应用一行权威状态（available/ready/failed/cancelled 事件或 GetUpdateStatus 拉取）。
    // 不触碰 applying/applyError——那是纯前端安装动作的 UI 状态。
    const applyRow = (row: UpdateStatusData | null | undefined) => {
        if (!row || !row.status) return;
        set({
            status: row.status,
            current: row.current ?? get().current,
            latest: row.latest ?? '',
            localPath: row.localPath ?? '',
            error: row.error ?? '',
            written: row.written ?? 0,
            total: row.total ?? 0,
            info: row.info ?? null,
        });
    };

    const mergeProgress = (p: {written?: number; total?: number} | null | undefined) => {
        if (!p) return;
        // 只在下载中时合并进度，避免迟到的 progress 事件污染其他状态。
        if (get().status !== 'downloading') return;
        set({written: p.written ?? 0, total: p.total ?? 0});
    };

    return {
        status: 'idle',
        current: '',
        latest: '',
        localPath: '',
        error: '',
        written: 0,
        total: 0,
        info: null,

        modalOpen: false,
        checking: false,
        applying: false,
        applyError: '',
        checkError: '',

        setModalOpen: (open) => set({modalOpen: open}),

        refresh: async () => {
            try {
                const row = (await GetUpdateStatus()) as unknown as UpdateStatusData | null;
                applyRow(row);
            } catch {
                // 状态拉取失败保持现状即可，不打扰用户。
            }
        },

        init: () => {
            // 先拉一次持久化状态：应用重启后靠它还原"已下载待安装"等状态。
            void get().refresh();
            const offs = [
                Events.On('update:available', (ev: any) => applyRow(ev?.data as UpdateStatusData)),
                Events.On('update:ready', (ev: any) => applyRow(ev?.data as UpdateStatusData)),
                Events.On('update:failed', (ev: any) => applyRow(ev?.data as UpdateStatusData)),
                Events.On('update:cancelled', (ev: any) => applyRow(ev?.data as UpdateStatusData)),
                Events.On('update:progress', (ev: any) => mergeProgress(ev?.data as {written?: number; total?: number})),
            ];
            return () => offs.forEach((off) => off());
        },

        checkNow: async () => {
            if (get().checking) return;
            set({checking: true, checkError: ''});
            try {
                await CheckUpdate();
            } catch (e) {
                // 检查失败是软失败：就地显示错误，不影响已有状态。
                set({checkError: errMsg(e)});
            } finally {
                set({checking: false});
                // CheckUpdate 内部不发"无更新"事件，拉一次状态行兜底。
                await get().refresh();
            }
        },

        silentCheck: async () => {
            try {
                await CheckUpdate();
            } catch {
                return;
            }
            await get().refresh();
        },

        download: async () => {
            const {info} = get();
            if (!info) return;
            set({status: 'downloading', written: 0, total: info.size ?? 0, error: '', applyError: ''});
            try {
                const row = (await DownloadUpdate(UpdateInfo.createFrom(info))) as unknown as UpdateStatusData | null;
                applyRow(row);
            } catch (e) {
                // RPC 调用本身失败也走 failed 态，与其他下载失败同一处理。
                applyRow({status: 'failed', error: errMsg(e), info});
            }
        },

        cancel: async () => {
            try {
                const row = (await CancelUpdateDownload()) as unknown as UpdateStatusData | null;
                applyRow(row);
            } catch {
                // 取消失败保持下载中，下次事件会纠正。
            }
        },

        apply: async () => {
            const {localPath, info, applying} = get();
            if (applying || !localPath || !info) return;
            set({applying: true, applyError: ''});
            try {
                await ApplyUpdate(localPath, UpdateInfo.createFrom(info));
                // 成功后后端会安排退出重启，保持 applying 即将退出。
            } catch (e) {
                // 安装失败保留 ready 态与按钮（逃生门），就地显示原始错误。
                set({applying: false, applyError: errMsg(e)});
            }
        },
    };
});
