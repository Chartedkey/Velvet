import { useEffect, useState } from 'react';
import { Search, Star } from 'lucide-react';
import { request } from './api';
import type { Config } from './imageLab';

type View = 'lab' | 'studio';
export type Picks = { favorites:string[]; last:Partial<Record<View,string>> };
const updated = 'velvet-image-picks';

// Lab and Studio retain their editing state while hidden.
export function useImageConfig() {
  const [config,setConfig] = useState<Config>();
  useEffect(()=>{
    function changed(event:Event) {
      const picks = (event as CustomEvent<Picks>).detail;
      setConfig(data=>data && {...data,picks});
    }
    window.addEventListener(updated,changed);
    return ()=>window.removeEventListener(updated,changed);
  },[]);
  return [config,setConfig] as const;
}

export async function savePick(change:{id:string;favorite:boolean}|{id:string;view:View}) {
  const detail = await request<Picks>('/lab/models/picks','PUT',change);
  window.dispatchEvent(new CustomEvent(updated,{detail}));
}

export function ImagePicker({data,view,value,select,disabled}:{data?:Config;view:View|'chat';value:string;select:(id:string)=>void;disabled:boolean}) {
  const [filter,show] = useState(false);
  const [search,query] = useState('');
  const [only,toggle] = useState(false);
  const [pending,wait] = useState(false);
  const [error,warn] = useState('');
  const favorites = new Set(data?.picks?.favorites);
  const favorite = favorites.has(value);
  const names = {chat:'Модель Студии',lab:'Мои модели',studio:'Модель изображения'};
  const empty = {chat:'Не выбрана',lab:'Новая конфигурация',studio:'Нет сохранённых моделей'};
  const options = Object.entries(data?.models || {}).map(([id,m])=>{
    const file = m.components?.checkpoint || m.components?.diffusion_model || '';
    const name = m.display_name || file || id;
    const directory = m.components?.checkpoint?'Checkpoints':'Diffusion_Models';
    const note = data?.notes?.[directory+'/'+file.replaceAll('\\','/')];
    return {id,name,note,file,star: favorites.has(id)};
  });
  const selected = options.find(m=>m.id===value);
  const matching = options.filter(m=>(!only || m.star) &&
    [m.name,m.file,m.note].some(text=>text?.toLowerCase().includes(search.trim().toLowerCase())));
  const hidden = selected && !matching.includes(selected);
  const starred = matching.filter(m=>m.star);
  const others = matching.filter(m=>!m.star);
  const option = (m:typeof options[number])=><option key={m.id} value={m.id}>{m.name}</option>;
  const locked = disabled || pending;
  async function save(change:Parameters<typeof savePick>[0]) {
    wait(true);warn('');
    try { await savePick(change); }
    catch (e) { warn((e as Error).message); }
    finally { wait(false); }
  }
  const action = favorite?'Убрать из избранного':'Добавить в избранное';
  return <div className="image-picker">
    <div className="picker-row">
      <label>{names[view]}
        <select value={value} disabled={locked} onChange={e=>{
          const id=e.target.value;
          select(id);
          if(view!=='chat' && id && data?.picks) void save({id,view});
        }}>
          {(view!=='studio'||!options.length)&&<option value="">{empty[view]}</option>}
          {value && !selected && <option value={value}>{value}{data?' · недоступна':''}</option>}
          {hidden && <option value={value} hidden>{selected.name}</option>}
          {!!starred.length && <optgroup label="★ Избранные">{starred.map(option)}</optgroup>}
          {starred.length && others.length ? <optgroup label="Остальные">{others.map(option)}</optgroup> : others.map(option)}
        </select>
      </label>
      <button type="button" className="icon-btn" aria-pressed={favorite} title={action} aria-label={action}
        disabled={locked||!selected||!data?.picks} onClick={()=>void save({id:value,favorite:!favorite})}>
        <Star size={18} fill={favorite?'currentColor':'none'}/>
      </button>
      <button type="button" className="icon-btn" aria-expanded={filter} title="Поиск и избранное" aria-label="Поиск и избранное"
        onClick={()=>{show(!filter);query('');toggle(false);}}><Search size={18}/></button>
    </div>
    {filter && <div className="picker-filters">
      <input type="search" aria-label="Поиск модели изображения" placeholder="Название, файл или заметка" value={search}
        onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}} onChange={e=>query(e.target.value)}/>
      <label className="check"><input type="checkbox" checked={only} onChange={e=>toggle(e.target.checked)}/>Только избранные</label>
      <small role="status">{matching.length?'Найдено · '+matching.length:'Нет совпадений'}{hidden?' · текущая модель вне фильтра':''}</small>
    </div>}
    {view==='chat' && selected?.note && <small className="model-file">{selected.note}</small>}
    {(error||data?.picks_error)&&<small role="alert">{error||data?.picks_error}</small>}
  </div>;
}
