import { capability, useCapabilities, VisionCheck } from './photoModels';
import { useState } from 'react';

export interface Preferences {
  protection?: import('./labTools').Policy;
  ollama_ram?: boolean;
  auto_start: boolean;
  stop_comfy_for_prompt?: boolean;
  monitor: boolean;
  keep_alive: number;
  stop_on_exit: boolean;
  selection: string | null;
}

type TextModel = { name: string; bytes: number | null; quantization: string | null; loaded: boolean | null };
type FileRow = { name: string; bytes: number | null; visible: boolean | null };
type Group = { directory: string; checked: boolean; incomplete: boolean; files: FileRow[] };
export type Catalog = { models: TextModel[]; skipped: number } | { root: string; groups: Group[] };

function size(bytes: number | null) {
  if (bytes === null) return 'Размер неизвестен';
  if (!bytes) return 'Пустой файл';
  return bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(2) + ' ГиБ' : (bytes / 1024 ** 2).toFixed(1) + ' МиБ';
}

function FileGroup({ group }: { group: Group }) {
  const [query, setQuery] = useState('');
  const found = group.files.filter(row => row.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <details className="model-group">
    <summary>{group.directory} · {group.files.length}
      {group.incomplete && <span className="error"> · Папка недоступна или проверена частично</span>}
      {!group.checked && <span className="muted"> · Без сверки с API</span>}
    </summary>
    {group.files.length > 8 && <input type="search" aria-label={'Поиск в ' + group.directory}
      placeholder="Поиск по имени файла" value={query} onChange={event => setQuery(event.target.value)} />}
    {!found.length && <p className="muted fine">Файлов не найдено.</p>}
    <ul className="model-list">
      {found.map(file => <li key={file.name}>
        <span>{file.name}</span>
        <span className="muted">{file.bytes === null ? 'Только в API' : size(file.bytes)}</span>
        {file.bytes !== null && <span className="muted">{file.visible === null ? 'На диске'
          : file.visible ? 'Имя найдено в API' : 'Нет в списке API'}</span>}
      </li>)}
    </ul>
  </details>;
}

export function ModelList({ catalog, selected, disabled, select }: {
  catalog: Catalog; selected: string | null; disabled: boolean; select: (name: string | null) => void;
}) {
  const caps=useCapabilities('models' in catalog?catalog.models:undefined);
  if ('groups' in catalog) return <div className="model-catalog">
    <h4>Библиотека ComfyUI</h4>
    <p className="fine muted">{catalog.root}</p>
    <p className="fine muted">Сравниваем имена внутри каждой папки. Совместимость с моделью и графом ещё не проверена.</p>
    {catalog.groups.map(group => <FileGroup group={group} key={group.directory} />)}
  </div>;

  const missing = selected && !catalog.models.some(model => model.name === selected);
  return <div className="model-catalog">
    <h4>Модели Ollama · {catalog.models.length}</h4>
    {!catalog.models.length && <p className="muted fine">Локальных моделей пока нет. После установки через Ollama обновите список.</p>}
    {catalog.skipped > 0 && <p className="muted fine">Пропущено облачных или нераспознанных записей · {catalog.skipped}</p>}
    {missing && <p className="error fine">Сохранённая модель «{selected}» недоступна. Выбор сохранён.</p>}
    <ul className="model-list">
      {catalog.models.map(model => <li key={model.name}>
        <label className="check"><input type="radio" name="test-model" checked={selected === model.name}
          disabled={disabled} onChange={() => select(model.name)} />{model.name}</label>
        <span className="muted">{size(model.bytes)} · {model.quantization || 'Квантование неизвестно'} · {capability(caps[model.name])}</span>
        <span>{model.loaded === null ? 'Статус неизвестен' : model.loaded ? 'В памяти' : 'На диске'}</span>
      </li>)}
    </ul>
    <p className="muted fine">Выбор доступен в разделе «Тестирование ИИ». Для персонажа выберите «Модели чата» в переписке.</p>
    {selected && !missing && caps[selected]?.vision && caps[selected]?.text &&
      <VisionCheck key={selected} model={selected} disabled={disabled}/>}
    {selected && <button className="button subtle small" disabled={disabled} onClick={() => select(null)}>Сбросить выбор</button>}
  </div>;
}
