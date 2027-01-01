import { useEffect, useState } from 'react';
import { Plus, RefreshCw, X } from 'lucide-react';
import { request } from './api';

export type Adapter = { name:string; strength:number; confirmed?:boolean };
export type LoraCatalog = { incomplete:boolean; files:{name:string; bytes:number}[] };
type Row = Adapter & { enabled:boolean };
type Result = { status:'match'|'unknown'|'error'; message:string; bytes?:number };

export function useLoras(profile:string, model:string | undefined, catalog?:LoraCatalog) {
  const [rows, setRows] = useState<Row[]>([]);
  const [check,setCheck] = useState<{key:string; catalog?:LoraCatalog; results?:Result[]; error?:string}>();
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const names = rows.filter(row=>row.enabled).map(row=>row.name);
  const key = JSON.stringify({profile, model, names});
  const current = check?.key === key && check.catalog === catalog ? check : undefined;
  const results = current?.results;
  useEffect(()=>{
    setConfirmed([]);
    setCheck(undefined);
    if (!model || !names.length) return;
    const controller = new AbortController();
    request<Result[]>('/lab/loras/inspect','POST', JSON.parse(key),controller.signal).then(results=>{
      if (!controller.signal.aborted) setCheck({key,catalog,results});
    }).catch(error=>{
      if (!controller.signal.aborted) setCheck({key,catalog,error:error.message});
    });
    return ()=>controller.abort();
  }, [key,catalog]);
  const active = rows.filter(row=>row.enabled).map(({name,strength})=>({name,strength,
    ...(confirmed.includes(name) ? {confirmed:true} : {})}));
  const ready = active.every(({name},i)=>results?.[i]?.status==='match' ||
    results?.[i]?.status==='unknown' && confirmed.includes(name));
  const bytes = results?.reduce((sum,r)=>sum+(r.bytes||0),0)||0;
  function reset(items:Adapter[]=[]) {
    setRows(items.map(({name,strength})=>({name,strength,enabled:true})));
    setConfirmed([]);
  }
  return {rows, setRows, reset, ready, active, bytes, catalog, model, error:current?.error,
    result:(name:string)=>results?.[names.indexOf(name)],confirmed,setConfirmed};
}

export function LoraPanel({state,disabled,refresh}:{
  state:ReturnType<typeof useLoras>; disabled:boolean; refresh:()=>void;
}) {
  const {rows,setRows,active,bytes,catalog,model,confirmed,setConfirmed}=state;
  const [choice,choose] = useState('');
  const choices = catalog?.files.filter(f=>!rows.some(r=>r.name===f.name)) || [];
  const selected = choices.find(f=>f.name===choice)?.name || choices[0]?.name || '';
  const update = (name:string, patch:Partial<Row>) => setRows(rows.map(r=>r.name===name?{...r,...patch}:r));
  return <details className="lab-tuning lora-panel">
    <summary>Дополнения LoRA{rows.length>0 && ' · включено '+active.length+' из '+rows.length}
      {bytes>0 && ' · '+Math.ceil(bytes/1048576)+' МиБ'}{!state.ready && ' · проверьте выбор'}</summary>
    <small className="muted">Поместите файлы .safetensors в Models\LoRA. До четырёх дополнений. Выбор сохраняется в параметрах кадра в Галерее.
      При смене модели выбор сбросится. В двух проходах LoRA действует на сцену и лицо.</small>
    <div className="reference-actions">
      <button type="button" className="button subtle small" disabled={disabled} onClick={refresh}>
        <RefreshCw size={15}/>Найти файлы LoRA</button>
      {catalog?.incomplete && <small className="lab-alert">Не удалось прочитать всю папку LoRA.</small>}
    </div>
    {!model && <small>Сначала выберите основную модель.</small>}
    {rows.length<4 && choices.length>0 && <div className="lora-add">
      <label>Файл LoRA<select disabled={disabled || !model} value={selected} onChange={e=>choose(e.target.value)}>
        {choices.map(f=><option key={f.name} value={f.name}>{f.name}</option>)}
      </select></label>
      <button type="button" className="button subtle small" disabled={disabled || !model || !selected}
        onClick={()=>{setRows([...rows,{name:selected,strength:0.8,enabled:true}]);choose('');}}>
        <Plus size={15}/>Добавить LoRA</button>
    </div>}
    {!catalog?.files.length && <small>Нет файлов LoRA. После копирования обновите список.</small>}
    {rows.map(({name,enabled,strength})=>{
      const result = state.result(name);
      return <div key={name} className="lora-row">
        <div className="lora-add">
          <label className="check"><input type="checkbox" checked={enabled} disabled={disabled}
            onChange={e=>update(name,{enabled:e.target.checked})}/>{name}</label>
          <button type="button" className="text-button" aria-label={'Убрать '+name} disabled={disabled}
            onClick={()=>setRows(rows.filter(r=>r.name!==name))}><X size={17}/></button>
        </div>
        <label>Сила LoRA · {strength.toFixed(2).replace('.',',')}
          <input type="range" min="0.05" max="2" step="0.05" value={strength} disabled={disabled || !enabled}
            aria-label={'Сила LoRA '+name} onChange={e=>update(name,{strength:e.target.valueAsNumber})}/>
        </label>
        {enabled && !state.error && <small role="status" className={result?.status==='error'?'lab-alert':'muted'}>
          {result?.message || 'Проверяем совместимость…'}</small>}
        {enabled && result?.status==='unknown' && <label className="check">
          <input type="checkbox" disabled={disabled} checked={confirmed.includes(name)}
            onChange={e=>setConfirmed(e.target.checked?[...confirmed,name]:confirmed.filter(v=>v!==name))}/>
          Я сверил модель и разрешаю пробный запуск</label>}
      </div>;
    })}
    {state.error && <small role="alert" className="lab-alert">{state.error}</small>}
    {!!rows.length && <small className="muted">Одна настройка силы применяется к модели и CLIP. Значение 1,00 означает полную силу LoRA. Проверка заголовка предварительная.
      Если автор указал слова активации, добавьте их в промт вручную.</small>}
  </details>;
}
