import { useState } from 'react';
import { API, request } from './api';

export type Outfit = {name:string; description:string};
export type Card = {id:string; name:string; appearance:string; portrait?:string; outfits?:Outfit[]};
export const portraitUrl = (card:Card) =>
  API+'/lab/appearances/'+encodeURIComponent(card.id)+'/portrait?ref='+encodeURIComponent(card.portrait || '');

export function PortraitPicker({label,disabled,choose}:{label:string;disabled:boolean;choose:(card:Card)=>void}) {
  const [cards,setCards]=useState<Card[]>();
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  async function open() {
    setLoading(true); setError('');
    try {
      const data=await request<{items:Card[]}>('/lab/appearances');
      setCards(data.items.filter(card=>card.portrait));
    } catch(e) {setError((e as Error).message);}
    finally {setLoading(false);}
  }
  return <>
    <button type="button" className="button small subtle" disabled={disabled||loading}
      aria-expanded={!!cards} onClick={()=>cards?setCards(undefined):void open()}>{loading?'Загрузка…':label}</button>
    {error && <small role="alert">{error}</small>}
    {cards && (!cards.length ? <small>В библиотеке нет сохранённых портретов. Можно выбрать файл с компьютера.</small> :
      <label>Чей портрет использовать<select value="" disabled={disabled} onChange={event=>{
        const card=cards.find(item=>item.id===event.target.value);
        if(card){setCards(undefined);choose(card);}
      }}>
        <option value="" disabled>Выберите персонажа</option>
        {cards.map(card=><option key={card.id} value={card.id}>{card.name}</option>)}
      </select></label>)}
  </>;
}

export function Outfits({items,set}:{items:Outfit[];set:(items:Outfit[])=>void}) {
  function edit(index:number,change:Partial<Outfit>) {
    set(items.map((item,i)=>index===i?{...item,...change}:item));
  }
  return <section className="surface form-section">
    <h2>Комплекты одежды · {items.length} / 12</h2>
    <p className="muted">Сохраните любимые образы вместе с анкетой. Для каждой сцены можно выбрать один комплект или описать одежду заново.</p>
    {items.map((item,i)=><div className="scene-person" key={i}>
      <label>Название комплекта<input value={item.name} maxLength={60} placeholder="Прогулка по Парижу"
        onChange={e=>edit(i,{name:e.target.value})}/></label>
      <label>Одежда и аксессуары<textarea rows={2} value={item.description} maxLength={400} placeholder="Бежевый тренч, зелёный шарф и кожаные ботинки"
        onChange={e=>edit(i,{description:e.target.value})}/></label>
      <button type="button" className="text-button" onClick={()=>{
        if((!item.name && !item.description) || window.confirm('Убрать комплект из анкеты?'))set(items.filter((_,index)=>index!==i));
      }}>Убрать комплект</button>
    </div>)}
    {items.length<12 && <button type="button" className="button subtle small"
      onClick={()=>set([...items,{name:'',description:''}])}>Добавить комплект</button>}
  </section>;
}
