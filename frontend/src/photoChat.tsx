import { createContext, useEffect, useRef, useState } from 'react';
import { MessageCircle, Send } from 'lucide-react';
import type { Job, Message } from './api';

type SendRequest = {request_id:string;content:string;photo?:string;frame?:string;consent?:boolean;picture?:'text'};
type Chat = {
  persona:string; name:string; model:string; vision?:string|null; messages:Message[];
  busy:boolean; job?:Job; error:string; cancel:(id:string)=>void; open:()=>void;
  send:(request:SendRequest,done:()=>void)=>Promise<void>;
};

export const ImageWorkspace = createContext(false);
export const PhotoChatContext = createContext<Chat|null>(null);

export function PhotoChat({chat,photo,frame,ready,close,visible}:{
  chat:Chat;photo:string;frame?:string;ready:boolean;close:()=>void;visible:boolean;
}) {
  const [draft,setDraft]=useState('');
  const [shared,markShared]=useState(false);
  const requestId=useRef('');
  const log=useRef<HTMLDivElement>(null);
  const job=chat.job;
  useEffect(()=>{
    if(visible && log.current)log.current.scrollTop=log.current.scrollHeight;
  },[visible,chat.messages,job?.text]);
  const disabled=chat.busy||!!job;
  async function send(attach:boolean) {
    if(disabled || (attach?!ready:!draft.trim()))return;
    requestId.current ||= crypto.randomUUID();
    try { await chat.send({request_id:requestId.current,content:draft.trim(),
      ...(attach?{consent:true,...(frame?{frame}:{photo:photo.split(',')[1]})}:{picture:'text'})},()=>{
      if(attach)markShared(true);
    }); } catch { return; }
    requestId.current='';
    setDraft('');
  }
  return <div hidden={!visible}>
    <div className="photo-controls">
      <strong>{chat.name} · основной чат</strong>
      <small>Зрение · {chat.vision||chat.model}<br/>Ответ · {chat.model}</small>
      <small>При включённой памяти персонаж учитывает недавние реплики. Временная беседа и её роль остаются отдельно.</small>
      <div role="log" className="scene-log" ref={log}>
        {chat.messages.slice(-20).map(item=><div key={item.id} className={'lab-turn '+item.role}>
          <b>{item.role==='user'?'Вы':chat.name}</b>{item.photo_id?'Фото · ':''}{item.content}</div>)}
        {job && <div role="status">{job.stage==='vision'?'Рассматривает фото…':job.text||'Готовит ответ…'}</div>}
        {!chat.messages.length&&!job&&<small>Начните беседу с фотографии.</small>}
      </div>
      {chat.error&&<div role="alert" className="lab-alert">{chat.error}</div>}
      <label>Сообщение персонажу<textarea rows={3} disabled={disabled} maxLength={4000} value={draft}
        placeholder={shared?'Продолжите разговор…':'Подпись к фото по желанию'}
        onChange={e=>{setDraft(e.target.value);requestId.current='';}}
        onKeyDown={e=>{if(e.ctrlKey&&e.key==='Enter'){e.preventDefault();void send(!shared);}}}/></label>
      {shared&&<small>Следующие сообщения идут без фото. Повторный просмотр добавит новую копию в чат.</small>}
      <div className="actions">
        {job?<button className="button subtle small" type="button" onClick={()=>chat.cancel(job.id)}>Остановить ответ</button>:<>
          <button type="button" className="button primary small" disabled={disabled||(shared?!draft.trim():!ready)}
            onClick={()=>void send(!shared)}><Send size={15}/>{shared?'Отправить сообщение':'Отправить фото персонажу'}</button>
          {shared&&<button type="button" className="text-button" disabled={disabled||!ready}
            onClick={()=>void send(true)}>Рассмотреть ещё раз</button>}
        </>}
        <button type="button" className="button subtle small" disabled={chat.busy}
          onClick={()=>{close();chat.open();}}><MessageCircle size={15}/>Продолжить в основном чате</button>
      </div>
    </div>
  </div>;
}
