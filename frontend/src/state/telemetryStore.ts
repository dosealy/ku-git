import {create} from 'zustand';

// 心跳的 baseURL 优先从 Wails 端的环境变量里读，dev 模式可手动覆盖
// 在浏览器中无法直接读 OS 环境变量，所以通过后端透传一个 GetUpdateBaseURL
// 这样的方法更稳；目前先固定为默认域名 + 进程前缀判断。
// 隐私说明：本 store 只保存一个随机生成的 instance_id，
// 不上传任何仓库路径、用户名、邮箱。

const STORAGE_KEY = 'kugit.instance-id';
const HEARTBEAT_INTERVAL_MS = 60_000;

function randomUUID(): string {
    // 优先用 crypto.randomUUID（Electron / 现代浏览器自带）
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    // fallback：36 字符的伪 UUID（不要求密码学强度，只是去标识）
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        crypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const h = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function loadOrCreateInstanceID(): string {
    try {
        const existing = localStorage.getItem(STORAGE_KEY);
        if (existing && existing.length >= 16) return existing;
    } catch {
        // localStorage 在严格隐私模式下可能抛错；继续走 fallback
    }
    const fresh = randomUUID();
    try {
        localStorage.setItem(STORAGE_KEY, fresh);
    } catch {
        // 同样吞掉
    }
    return fresh;
}

interface TelemetryState {
    instanceId: string;
    started: boolean;
    start: (baseURL: string, version: string, os: string, arch: string) => void;
    stop: () => void;
}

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
    instanceId: loadOrCreateInstanceID(),
    started: false,
    start: (baseURL, version, os, arch) => {
        if (get().started) return;
        set({started: true});
        const {instanceId} = get();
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
}));
