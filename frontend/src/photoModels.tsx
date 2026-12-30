import { useEffect, useState } from 'react';
import { ScanEye } from 'lucide-react';
import { request } from './api';
import { useRun, type Run } from './labTools';

export type Capabilities = Record<string,{text:boolean;vision:boolean;thinking?:boolean}>;
export const capability = (info?:Capabilities[string]) => !info?'Возможности неизвестны':
  !info.text?'Без диалога':info.vision?'Текст и зрение':'Текст';

export async function inspect(names:string[],signal:AbortSignal) {
  const result:Capabilities={};
  for(let i=0;i<names.length;i+=32) {
    Object.assign(result,await request<Capabilities>('/lab/photo-models','POST',{names:names.slice(i,i+32)},signal));
  }
  return result;
}

export function useCapabilities(models?:{name:string}[]) {
  const [caps,set]=useState<Capabilities>({});
  useEffect(()=>{
    const controller=new AbortController();
    set({});
    if(models) void inspect(models.map(m=>m.name),controller.signal).then(result=>{
      if(!controller.signal.aborted)set(result);
    }).catch(()=>{ /* Keep the unknown state when the local server cannot confirm capabilities. */ });
    return ()=>controller.abort();
  },[models]);
  return caps;
}

const colors:Record<string,string>={red:'красный',blue:'синий',green:'зелёный',yellow:'жёлтый'};
export function VisionCheck({model,disabled}:{model:string;disabled:boolean}) {
  const run=useRun<Run & {answers?:{text:string;passed:boolean;expected:string}[]}>(()=>{});
  const result=run.result?.answers?.[0];
  return <div className="vision-check">
    {run.busy?<button className="button small subtle" type="button" disabled={!run.active||run.cancelling}
      onClick={()=>void run.cancel()}>Остановить проверку</button>:
      <button type="button" className="button small subtle" disabled={disabled}
        onClick={()=>void run.start('/lab/reactions',{mode:'probe',routes:[{vision:model}]})}>
        <ScanEye size={16}/>Проверить зрение</button>}
    <small>Локальный тест с двумя цветными фигурами. Модель загрузится на GPU.</small>
    {run.error && <small role="alert">{run.error}</small>}
    {result && <p role="status"><b>{result.passed?'Оба цвета распознаны':'Цвета или формат ответа не совпали'}</b>
      {' · Слева направо — '+result.expected.split(' ').map(word=>colors[word]).join(', ')+'. Ответ модели — '+result.text}</p>}
  </div>;
}
