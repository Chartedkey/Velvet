import { useState } from 'react';
import { ArrowDown, ArrowUp, Bookmark, Gauge } from 'lucide-react';
import type { State } from './api';
import { Modal } from './views';

export type Direction = 'before' | 'after' | 'latest';
const gib = (value?: number) => value == null ? '—' : (value / 1024).toFixed(1) + ' ГиБ';

export function ChatHistory({ state, busy, change, memory }: {
  state: State; busy: boolean; change: (direction: Direction) => void; memory: () => void;
}) {
  const [detail, setDetail] = useState(false);
  const latest = [...state.messages].reverse().find(message => message.usage);
  const data = state.chat && !state.newer ? latest?.usage : undefined;
  const count = state.memories.filter(item => item.status === 'draft').length;
  if (!state.older && !state.newer && !data && !count) return null;
  const tokens = data && (data.prompt || data.estimated);
  return <div className="chat-history">
    {state.older && <button disabled={busy} onClick={() => change('before')}><ArrowUp size={14}/>Раньше</button>}
    {state.newer && <>
      <button disabled={busy} onClick={() => change('after')}><ArrowDown size={14}/>Позже</button>
      <button disabled={busy} onClick={() => change('latest')}>К последним</button>
    </>}
    {data && tokens != null && <>
      <button onClick={() => setDetail(true)} className="context-level" title="Контекст и память последнего ответа">
        <Gauge size={14}/>Контекст {data.prompt ? '' : '≈'}{Math.round(100 * tokens / data.context)} %
        <meter min={0} max={data.context} value={tokens} aria-label="Заполнение контекста"/>
      </button>
      {detail && <Modal title="Последний ответ" close={() => setDetail(false)}>
        <div className="form-section">
          <h3>Контекст · {data.prompt ? '' : '≈'}{tokens} из {data.context} токенов</h3>
          <p className="muted fine">{data.prompt ? 'Длина входа по данным Ollama.' : 'Оценка длины входа по числу символов.'} Включает профиль, память, историю и текущий запрос.</p>
          <dl className="lab-details">
            <dt>Реплик из истории</dt><dd>{data.history}</dd>
            <dt>Записей из памяти</dt><dd>{data.memories}</dd>
            <dt>Пик VRAM</dt><dd>{gib(data.peak_vram)}</dd>
            <dt>Пик RAM</dt><dd>{gib(data.peak_ram)}</dd>
          </dl>
          <p className="muted fine">Пики по всей системе во время ответа, включая обработку фото и подготовку черновиков. При заполнении контекста старые реплики остаются в истории.</p>
        </div>
      </Modal>}
    </>}
    {count > 0 && <button onClick={memory} className="draft-link"><Bookmark size={14}/>В память · {count}</button>}
  </div>;
}
