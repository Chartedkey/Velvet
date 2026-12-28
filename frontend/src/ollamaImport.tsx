import { useState } from 'react';
import { FolderSearch } from 'lucide-react';
import { request } from './api';

type Row = {name:string; id?:string; missing?: Record<string,number>; bytes?:number; exists?:boolean; issue?:string};
type Scan = {source:string; target:string; free:number; reserve:number; scan:string; models:Row[]};
const size = (n:number) => (n / 1024 ** 3).toLocaleString('ru-RU',{maximumFractionDigits:2}) + ' ГиБ';

export function OllamaImport({disabled, progress, refresh, setPending}: {
  disabled:boolean; progress?:number; refresh:()=>Promise<string[]>; setPending:(active:boolean)=>void;
}) {
  const [scan,setScan] = useState<Scan>();
  const [selected,setSelected] = useState<string[]>([]);
  const [busy,setBusy] = useState('');
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const chosen = scan?.models.filter(row => row.id && selected.includes(row.id)) ?? [];
  const parts = new Map(chosen.flatMap(row=>Object.entries(row.missing ?? {})));
  const bytes = Array.from(parts.values()).reduce((a,b)=>a+b,0);
  const enough = !!scan && bytes + scan.reserve <= scan.free;
  const locked = disabled || !!busy;

  async function perform(action: 'find'|'browse'|'import') {
    if (action === 'import' && !window.confirm('Скопировать выбранные модели ('+chosen.length+') в '+scan?.target+
        '? Исходники сохранятся. Существующие файлы останутся на месте.')) return;
    setError(''); setNotice(''); setBusy(action); setPending(true);
    try {
      if (action !== 'import') {
        const data = await request<Scan|null>('/engines/ollama/find?browse='+(action === 'browse'), 'POST');
        if (data) {setScan(data); setSelected([]);}
        return;
      }
      const result = await request<{count:number}>('/engines/ollama/import', 'POST',{scan:scan?.scan, ids:selected});
      setScan(undefined); setSelected([]);
      const names = await refresh();
      const missing = chosen.filter(row => !names.includes(row.name));
      setNotice('Проверено моделей в Velvet · '+result.count+'. '+(missing.length
        ? 'Сервер пока не показывает все модели. Проверьте папку и запустите Ollama из Velvet.'
        : 'Модели доступны в Ollama. В помощнике нажмите «Обновить список».'));
    } catch (e) {setError((e as Error).message);}
    finally {setBusy(''); setPending(false);}
  }
  return <section className="import-models">
    <div className="actions">
      <button className="button subtle small" disabled={locked} onClick={()=>void perform('find')}>
        <FolderSearch size={16}/>Найти и импортировать модели Ollama</button>
      <button className="text-button" disabled={locked} onClick={()=>void perform('browse')}>Выбрать другую папку моделей</button>
    </div>
    {busy && <p role="status">{busy==='import'?'Копирование и проверка файлов…':'Ищем модели…'}</p>}
    {busy==='import' && progress!=null && <progress aria-label="Проверено файлов по объёму" value={progress} max={1}/>}
    {error && <p role="alert" className="lab-alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {scan && <div className="lab-options">
      <div className="section-title"><strong>Импорт в Velvet</strong>
        <button className="text-button" disabled={locked} onClick={()=>setScan(undefined)}>Скрыть</button></div>
      <small>Из папки {scan.source}<br/>В папку {scan.target}</small>
      {!scan.models.length && <p>В папке manifests нет записей Ollama.</p>}
      {scan.models.map((row,i)=><label className="check" key={row.id??i}>
        <input type="checkbox" disabled={locked || !row.id} checked={selected.includes(row.id??'')}
          onChange={e=>setSelected(e.target.checked?[...selected,row.id!]:selected.filter(id=>id!==row.id))}/>
        <span>{row.name}<br/><small className="muted">{row.issue ?? (size(row.bytes!) +
          (row.exists?' · уже в Velvet, можно проверить':' · можно импортировать'))}</small></span>
      </label>)}
      <small>Для выбранных моделей нужно {size(bytes)} · свободно {size(scan.free)}. Общие файлы учтены один раз.</small>
      {!enough && <small className="lab-alert">Освободите место с учётом резерва {size(scan.reserve)}.</small>}
      <button className="button primary small" disabled={locked || !chosen.length || !enough}
        onClick={()=>void perform('import')}>Проверить и импортировать · {chosen.length}</button>
    </div>}
  </section>;
}
