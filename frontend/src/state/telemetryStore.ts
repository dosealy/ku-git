import {create} from 'zustand';

// 隐私说明：本 store 只保存一个随机生成的 instance_id，
// 不上传任何仓库路径、用户名、邮箱。统计默认开启，用户可在「关于」里关闭；
// 关闭后不再发送心跳。

const ENABLED_KEY = 'kugit.telemetry-enabled';
const HEARTBEAT_INTERVAL_MS = 60_000;

function loadEnabled(): boolean {
    try {
        return localStorage.getItem(ENABLED_KEY) !== 'false';
    } catch {
        return true;
    }
}

interface TelemetryParams {
    baseURL: string;
    version: string;
    os: string;
    arch: string;
    instanceId: string;
}

interface TelemetryState {
    instanceId: string;
    started: boolean;
    /** 用户是否允许发送匿名使用统计。 */
    enabled: boolean;
    start: (baseURL: string, version: string, os: string, arch: string, instanceId: string) => void;
    stop: () => void;
    /** 开关统计：关闭立即停止心跳，开启则用上次 start 的参数重新开始。 */
    setEnabled: (enabled: boolean) => void;
}

// start() 收到的参数，开关重新打开时用它恢复心跳。
let lastParams: TelemetryParams | null = null;

let timer: ReturnType<typeof setInterval> | null = null;

async function sendHeartbeat(
    baseURL: string,
    instanceId: string,
    version: string,
    os: string,
    arch: string,
): Promise<void> {
    try {
        await fetch(`${baseURL.replace(/\/+$/, '')}/heartbeat`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                instanceId,
                os: os || 'unknown',
                arch: arch || 'unknown',
                version,
            }),
            // keepalive 让页面关闭时也能尽力完成
            keepalive: true,
        });
    } catch {
        // 心跳失败永远吞掉——绝不影响 UI
    }
}

export const useTelemetryStore = create<TelemetryState>((set, get) => ({
    instanceId: '',
    started: false,
    enabled: loadEnabled(),
    start: (baseURL, version, os, arch, instanceId) => {
        lastParams = {baseURL, version, os, arch, instanceId};
        if (get().started || !get().enabled) return;
        set({started: true, instanceId});
        // 启动时立刻打一发
        void sendHeartbeat(baseURL, instanceId, version, os, arch);
        timer = setInterval(() => {
            void sendHeartbeat(baseURL, instanceId, version, os, arch);
        }, HEARTBEAT_INTERVAL_MS);
    },
    stop: () => {
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
        set({started: false});
    },
    setEnabled: (enabled) => {
        try {
            localStorage.setItem(ENABLED_KEY, String(enabled));
        } catch {
            // 无法持久化时仍然对本次运行生效
        }
        set({enabled});
        if (!enabled) {
            get().stop();
        } else if (lastParams) {
            get().start(lastParams.baseURL, lastParams.version, lastParams.os, lastParams.arch, lastParams.instanceId);
        }
    },
}));
