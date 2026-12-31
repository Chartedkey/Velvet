import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { request, type ChatConfig } from './api';
import { ModelSelect } from './labTools';
import { Modal } from './views';

export function ChatSetup({ persona, config, preferred, close, saved }: {
  persona: string; config?: ChatConfig|null; preferred?: string|null; close:()=>void; saved:()=>Promise<unknown>;
}) {
  const [model, setModel] = useState(config?.model || '');
  const [vision, setVision] = useState(config?.vision || '');
  const [catalog, setCatalog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function apply(local:boolean) {
    setBusy(true); setError('');
    try {
      await request('/chat/settings', 'PUT', {
        persona_id:persona, model:local?model:null, vision:local && vision?vision:null,
      });
      await saved();
      close();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <Modal title="Модели чата" close={()=>{ if (!busy) close(); }}>
    <div className="form-section chat-setup">
      <p className="muted fine">Настройки для этого персонажа. Нажмите «Обновить список», чтобы увидеть установленные модели.</p>
      <ModelSelect value={model} set={setModel} disabled={busy} selected={preferred} catalog={setCatalog}/>
      <label>Модель зрения<select value={vision} disabled={busy} onChange={e=>setVision(e.target.value)}>
        <option value="">Та же модель</option>
        {vision && !catalog.includes(vision) && <option value={vision}>{vision}</option>}
        {catalog.map(name=><option key={name}>{name}</option>)}
      </select></label>
      <small>Зрение описывает фотографию. Собеседник получает описание, вашу подпись, профиль персонажа и доступную историю. Фото и переписка сохраняются локально.</small>
      <small>Без фото достаточно текстовой модели. Если у неё нет зрения, выберите для снимков отдельную модель с поддержкой изображений.</small>
      {error && <div role="alert" className="lab-alert">{error}</div>}
      <div className="actions">
        <button className="button primary" disabled={busy || !model || !!vision && !!catalog.length && !catalog.includes(vision)}
          onClick={()=>void apply(true)}><MessageCircle size={16}/>Включить Ollama</button>
        {config && <button className="button subtle" disabled={busy} onClick={()=>void apply(false)}>Вернуться в демо</button>}
      </div>
    </div>
  </Modal>;
}
