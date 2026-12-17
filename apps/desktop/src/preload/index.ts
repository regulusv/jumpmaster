import { contextBridge, ipcRenderer } from "electron";

/** The only bridge between the page and the app: a few calls and a few event channels. */
const CHANNELS = ["state", "frame", "marker", "speech", "confirm", "ask", "confirm-cancel", "focus-input"] as const;
type Channel = (typeof CHANNELS)[number];

const api = {
  getState: () => ipcRenderer.invoke("get-state"),
  submit: (text: string) => ipcRenderer.invoke("submit", text),
  stop: () => ipcRenderer.invoke("stop"),
  resume: () => ipcRenderer.invoke("resume"),
  refreshView: () => ipcRenderer.invoke("refresh-view"),
  setVoiceReplies: (on: boolean) => ipcRenderer.invoke("voice-replies", on),
  transcribe: (audio: { data: string; mime: string }) => ipcRenderer.invoke("transcribe", audio) as Promise<string>,
  answerConfirm: (id: number, ok: boolean) => ipcRenderer.invoke("confirm-answer", id, ok),
  answerAsk: (id: number, answer: string | undefined) => ipcRenderer.invoke("ask-answer", id, answer),
  on: (channel: Channel, cb: (payload: unknown) => void) => {
    if (!CHANNELS.includes(channel)) throw new Error(`unknown channel ${channel}`);
    const listener = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
};

export type JumpmasterApi = typeof api;
contextBridge.exposeInMainWorld("jumpmaster", api);
