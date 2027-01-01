import { useState } from 'react';
import { Camera, SlidersHorizontal } from 'lucide-react';
import { API, type FaceRun, type Message } from './api';
import type { Crop } from './faceCrop';
import { Modal } from './views';

export type SceneAction = { message:Message; compare:boolean; requestId:string };

function Face({src, crop, label}: {src:string; crop:Crop; label:string}) {
  const [missing,setMissing] = useState(false);
  return <div>
    <div className="face-preview">
      {missing ? <span>Файл недоступен</span> : <img alt={label} src={src}
        style={{left:-crop.x/crop.side*100+'%',top:-crop.y/crop.side*100+'%'}}
        onError={()=>setMissing(true)}
        onLoad={e=>{ e.currentTarget.style.width=e.currentTarget.naturalWidth/crop.side*100+'%'; }}/>}
    </div>
    <small>{label}</small>
  </div>;
}

const studio = (id:string)=>API+'/studio/images/'+id;
function Faces({run}: {run:FaceRun}) {
  const plus=run.adapter==='plus';
  return <>
    <div className="face-comparison scene-faces">
      <Face label="Основной портрет" src={API+'/references/'+run.portrait} crop={run.area}/>
      <Face label="Первый проход" src={studio(run.original)} crop={run.crop}/>
      {run.other && <Face label={plus?'Plus Face':'Plus'} src={studio(run.other)} crop={run.crop}/>}
      <Face label={plus?'Plus':'Plus Face'} src={studio(run.final)} crop={run.crop}/>
    </div>
    <small>Seed {run.seed} · лицо {run.strength} % · перерисовка {run.denoise} %</small>
    {run.other ? <small>Чтобы использовать понравившийся вариант, выберите адаптер в «Модели чата → Фото персонажа».</small> :
      <small>Сравнение повторит только обработку лица на исходной сцене из Галереи с тем же Seed и рамкой.
        {plus && ' Для Plus Face нужен файл ip-adapter-plus-face_sdxl_vit-h.safetensors в Models/Face.'}</small>}
  </>;
}

export function SceneDialog({action, submit, close, busy, error}:{
  action:SceneAction; submit:(notes:string)=>void; close:()=>void; busy:boolean; error:string;
}) {
  const [notes,setNotes] = useState('');
  const run=action.compare ? action.message.comparison : undefined;
  return <Modal title={run?'Сравнить лицо':'Уточнить сцену'} close={()=>{if(!busy) close();}}>
    <div className="form-section chat-setup scene-dialog">
      {run ? <Faces run={run}/> : <>
        <blockquote>{action.message.content}</blockquote>
        <label>Что изменить или добавить?
          <textarea rows={3} maxLength={4000} value={notes} disabled={busy}
            onChange={e=>setNotes(e.target.value)} placeholder="Например, в полный рост, на закате"/>
        </label>
        <small>Пожелания относятся только к этому снимку. Черновик переписки сохранится.</small>
      </>}
      {error && <div role="alert" className="lab-alert">{error}</div>}
      <div className="actions">
        {!run?.other && <button className="button primary" disabled={busy} onClick={()=>submit(notes.trim())}>
          {run?<SlidersHorizontal size={16}/>:<Camera size={16}/>}
          {run?(run.adapter==='plus'?'Попробовать Plus Face':'Попробовать Plus'):'Создать фото'}</button>}
        <button className="button subtle" disabled={busy} onClick={close}>{run?'Готово':'Отмена'}</button>
      </div>
    </div>
  </Modal>;
}
