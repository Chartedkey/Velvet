import type { Crop } from './faceCrop';
export type FaceAdapter = 'plus' | 'plus_face';
export interface FaceRun {
  original:string; final:string; other:string|null; portrait:string; area:Crop; crop:Crop;
  seed:number; strength:number; denoise:number; adapter:FaceAdapter;
}
export const API = '/api/v1';

export async function request<T = unknown>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const form = body instanceof FormData;
  const response = await fetch(API + path, {
    method, signal,
    headers: body && !form ? { 'Content-Type': 'application/json' } : {},
    body: form ? body : body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message || 'Не удалось выполнить операцию.'), {code:result.code});
  return result as T;
}

export const traitLabels = {
  warmth: 'Теплота', humor: 'Юмор', initiative: 'Инициативность', romance: 'Романтичность',
  talkative: 'Разговорчивость', seriousness: 'Серьёзность', empathy: 'Эмпатичность',
  confidence: 'Уверенность', independence: 'Самостоятельность',
};
export type Trait = keyof typeof traitLabels;
export type Traits = Record<Trait, number>;
export const neutral = Object.fromEntries(Object.keys(traitLabels).map(key => [key, 50])) as Traits;

export interface Character {
  description?: string; system_prompt?: string;
  persona_id?: string;
  portrait_reference_id?: string | null;
  avatar_reference_id?: string | null;
  name: string; age: number; style: string; appearance: string; biography: string;
  interests: string; personality: string; speech: string; relationship: string;
  greeting: string; traits: Traits; references: string[]; confirmed?: boolean;
  version?: number; demo?: boolean;
}

export const blankCharacter: Character = {
  name: '', age: 25, style: '', appearance: '', biography: '', interests: '', personality: '',
  speech: '', relationship: '', greeting: '', traits: neutral, references: [],
};

export interface Settings {
  profile: 'eco' | 'balanced' | 'quality';
  hardware: 'auto' | 'target';
  panel: boolean;
}

export interface ImageParams {
  prompt: string; clothing: string; background: string; lighting: string;
  style: string; size: string; in_chat: boolean; simulate_oom: boolean;
}

export const emptyImage: ImageParams = {
  prompt: '', clothing: '', background: '', lighting: '', style: '', size: '512×768',
  in_chat: false, simulate_oom: false,
};

export interface Media {
  id: string; url: string; favorite: boolean; created_at: string; parameters: ImageParams;
}

export interface Message {
  comparison?:FaceRun; scene_excerpt?:string;
  review_failed?: boolean;
  usage?: { prompt?: number|null; estimated: number; context: number; history: number; memories: number;
    peak_ram?: number; peak_vram?: number };
  id: string; role: 'assistant' | 'user'; content: string; created_at: string;
  source?: string; media_id?: string; provider?: string; photo_id?: string; generated?:boolean; first_pass?:boolean; discuss?:string; photo_deleted?: boolean; limited?: boolean;
}

export const categories = ['Факты', 'События', 'Предпочтения', 'Отношения', 'Резюме'] as const;
export type Category = typeof categories[number];

export interface MemoryInput {
  keywords?: string;
  content: string; category: Category; pinned: boolean; source: string | null;
}

export interface Memory extends MemoryInput {
  id: string; status: string; created_at: string;
}

export type ChatConfig = { model:string; vision?:string|null; pictures?:{
  model:string; recipe?:boolean; helper?:string|null; portrait?:string|null; crop?:Crop|null;
  adapter?:FaceAdapter; features?:string; strength?:number; denoise?:number;
} };

export interface Job {
  local?:boolean; stage?:string; steps?:number[];
  id: string; kind: 'chat' | 'image'; status: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';
  text: string; result: string | null; error: { code: string; message: string } | null;
}

export interface State {
  image_workspace?: boolean;
  older?: boolean; newer?: boolean;
  chat?: ChatConfig|null;
  character: Character | null; messages: Message[]; media: Media[]; memories: Memory[];
  references: { id: string }[]; settings: Settings; jobs: Job[];
  profiles: Record<Settings['profile'], { label: string; chunks: number; image_mib: number }>;
}

export interface Diagnostics {
  version: string; ram_total: number; ram_free: number; disk_free: number; data_path: string; cuda: string;
  gpu: { available: boolean; reason?: string; name?: string; free?: number; total?: number; driver?: string };
  target: { system: string; cpu: string; gpu: string; vram: number; ram: number };
  engines: Record<string, string>;
}

export function portrait(character?: Character | null) {
  const reference = character?.avatar_reference_id || (!character?.portrait_reference_id && character?.references[0]);
  return reference ? API + '/references/' + encodeURIComponent(reference) : '/portrait.webp';
}

export function dateLabel(iso: string) {
  return new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}

export function readDraft<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') as T ?? fallback;
  } catch {
    return fallback;
  }
}
