import { Outfits } from './looks';
import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Download, ImagePlus, RotateCcw, Sparkles, UserRound, X } from 'lucide-react';
import { API, blankCharacter, neutral, portrait, readDraft, request, traitLabels } from './api';
import type { Character, State, Trait } from './api';
import { PersonaAssistant } from './personaAssistant';
import { DescribePhoto } from './appearance';
import { importPersona, ModelFields, PersonaDirectory } from './persona';
import type { Catalog, Directory, Persona, PersonaDetail } from './persona';

const tabs = ['Личность', 'Внешность', 'Модели', 'Память'] as const;

const fields = {
  style: 'Визуальный стиль', appearance: 'Внешность', biography: 'Биография', interests: 'Интересы',
  personality: 'Характер', speech: 'Манера речи', relationship: 'Контекст знакомства', greeting: 'Приветствие',
} as const;

export function Heading({ title, subtitle }: { title: string; subtitle?: string }) {
  return <header className="view-heading"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</header>;
}

export function CharacterEditor({ state, vision, wizard, onSave, onBack, onReplace, refresh }: {
  vision: { enabled: boolean; selected?: string | null; refresh: () => void };
  state: State; wizard: boolean; onSave: (form: Character) => Promise<void>;
  onBack: () => void; onReplace: () => void; refresh: () => Promise<State>;
}) {
  const [form, setForm] = useState<Character>(() => wizard
    ? readDraft('velvet-character-draft', blankCharacter) : state.character ?? blankCharacter);
  const [mode, setMode] = useState(() => wizard ? readDraft('velvet-character-mode', 'manual') : 'photos');
  const [step, setStep] = useState(0);
  const [consent, setConsent] = useState(false);
  const [assistant, setAssistant] = useState(false);
  const [newName, setNewName] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const personaId = state.character?.persona_id;
  const [tab, setTab] = useState<typeof tabs[number]>('Личность');
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [advanced, setAdvanced] = useState<Persona | null>(null);
  const [saved, setSaved] = useState<Persona | null>(null);
  const [loadError, setLoadError] = useState('');
  const [catalogError, setCatalogError] = useState('');
  const [versions, setVersions] = useState<Character[] | null>(null);
  const keyChanged = !wizard && state.character && (
    ['name', 'age', 'style', 'appearance', 'references'] as const
  ).some(key => JSON.stringify(state.character?.[key]) !== JSON.stringify(form[key]));
  const avatarChanged = advanced && saved && (advanced.avatar_reference_id !== saved.avatar_reference_id ||
    advanced.portrait_reference_id !== saved.portrait_reference_id);
  const confirmChange = (wizard && !!state.character) || keyChanged || avatarChanged;
  const dirty = !wizard && (
    JSON.stringify(form) !== JSON.stringify(state.character) || JSON.stringify(advanced) !== JSON.stringify(saved)
  );

  useEffect(() => {
    if (wizard || !personaId) return;
    let live = true;
    void Promise.all([
      request<Directory>('/personas'),
      request<PersonaDetail>('/personas/' + personaId),
    ]).then(([list, profile]) => {
      if (!live) return;
      setDirectory(list);
      setAdvanced(profile.persona);
      setSaved(profile.persona);
    }).catch(issue => { if (live) setLoadError(issue.message); });
    void request<Catalog>('/persona-catalog').then(value => {
      if (live) setCatalog(value);
    }).catch(issue => { if (live) setCatalogError(issue.message); });
    return () => { live = false; };
  }, [personaId, wizard]);

  function updateAdvanced(patch: Partial<Persona>) {
    setAdvanced(previous => previous ? { ...previous, ...patch } : null);
  }

  function update(patch: Partial<Character>) {
    const next = { ...form, ...patch };
    setForm(next);
    if (wizard) localStorage.setItem('velvet-character-draft', JSON.stringify(next));
  }

  async function handle(action: () => Promise<void>) {
    setPending(true);
    setError('');
    setNotice('');
    try { await action(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Операция не выполнена.'); }
    finally { setPending(false); }
  }

  async function upload(files: File[]) {
    if (!consent || files.length + state.references.length > 10) {
      setError('Подтвердите право использования и выберите до 10 изображений.');
      return;
    }
    await handle(async () => {
      const ids = [...form.references];
      try {
        for (const photo of files) {
          const body = new FormData();
          body.append('photo', photo);
          body.append('consent', 'true');
          const result = await request<{ id: string }>('/references?owner=' + (personaId ?? ''), 'POST', body);
          ids.push(result.id);
        }
      } finally {
        update({ references: ids });
        await refresh();
      }
    });
  }

  function validate() {
    const outfits=advanced?.outfits || [];
    if(outfits.some(o=>!o.name.trim()||!o.description.trim()) ||
      new Set(outfits.map(o=>o.name.trim().toLowerCase())).size!==outfits.length) {
      setError('На вкладке «Внешность» заполните описание и уникальное название каждого комплекта.');
      return false;
    }
    if (!form.name.trim() || (wizard && !form.greeting.trim()) || !Number.isInteger(form.age) || form.age < 18 || form.age > 120) {
      setError('Укажите имя, возраст от 18 до 120 лет и приветствие.');
      return false;
    }
    if (wizard && mode !== 'manual' && !form.references.length) {
      setError('Добавьте хотя бы один локальный референс.');
      return false;
    }
    if (wizard && mode === 'description' && !form.appearance.trim()) {
      setError('Опишите внешность вымышленного персонажа.');
      return false;
    }
    setError('');
    return true;
  }

  function renderField(key: keyof typeof fields) {
    return <label key={key}>{fields[key]}<textarea value={form[key]} maxLength={key === 'style' ? 100 : 4000} rows={2}
      required={wizard && (key === 'greeting' || (key === 'appearance' && mode === 'description'))}
      onChange={event => update({ [key]: event.target.value })} /></label>;
  }

  const describe = <DescribePhoto {...vision} current={form.appearance} disabled={pending}
    apply={appearance => {
      update({appearance, confirmed: false});
      setNotice('Описание перенесено в анкету. Проверьте текст и сохраните персонажа.');
    }}/>;

  const references = <section className="surface form-section">
    <h2>Локальные референсы</h2>
    <p className="muted">До 10 JPG, PNG или WebP, до 20 МБ каждый. Сохраняются на этом устройстве.</p>
    <label className="check"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />
      Подтверждаю право использования и возраст 18+ людей на изображениях</label>
    <div className="reference-row">
      {state.references.map(ref => <div key={ref.id} className="reference">
        <button type="button" className={form.references.includes(ref.id) ? 'selected' : ''} title="Выбрать референс"
          aria-pressed={form.references.includes(ref.id)} onClick={() => update({
            references: form.references.includes(ref.id) ? form.references.filter(id => id !== ref.id) : [...form.references, ref.id],
          })}><img src={API + '/references/' + ref.id} alt="Референс" /></button>
        <button type="button" className="icon-btn delete-ref" aria-label="Удалить референс" onClick={() => {
          if (window.confirm('Удалить локальный референс?')) void handle(async () => {
            await request('/references/' + ref.id, 'DELETE');
            update({ references: form.references.filter(id => id !== ref.id) });
            if (advanced?.portrait_reference_id === ref.id) updateAdvanced({ portrait_reference_id: null });
            if (advanced?.avatar_reference_id === ref.id) updateAdvanced({ avatar_reference_id: null });
            await refresh();
          });
        }}><X size={14} /></button>
      </div>)}
      <label className="upload"><ImagePlus size={24} /><span>Добавить фото</span>
        <input aria-label="Добавить фото" type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={!consent || pending}
          onChange={event => { if (event.target.files?.length) void upload(Array.from(event.target.files)); event.target.value = ''; }} />
      </label>
    </div>
  </section>;

  return <div className="view-scroll">
    {wizard && <button className="text-button" onClick={step ? () => setStep(0) : onBack}><ArrowLeft size={16} /> Назад</button>}
    <Heading title={wizard ? 'Создать персонажа' : 'Профиль персонажа'}
      subtitle={wizard ? 'Настройте внешность, характер и историю знакомства.' : 'Настройте личность, внешний вид, модели и память.'} />
    {!wizard && personaId && directory && <PersonaDirectory directory={directory} active={personaId}
      pending={pending} disabled={dirty} assist={vision.enabled ? setNewName : undefined} onChange={(path, body) => void handle(async () => {
        if (body instanceof File) await importPersona(body);
        else await request(path, 'POST', body);
        await refresh();
      })} />}
    {!wizard && <div className="segmented" aria-label="Разделы профиля">
      {tabs.map(label => <button key={label} type="button" aria-pressed={tab === label} onClick={() => setTab(label)}>{label}</button>)}
    </div>}
    {!wizard && loadError && <p className="error" role="alert">{loadError}</p>}
    {wizard && <div className="segmented">
      {[['manual', 'Вручную'], ['description', 'Фото и описание'], ['photos', 'Только фото']].map(([value, label]) =>
        <button key={value} type="button" aria-pressed={mode === value} onClick={() => {
          setMode(value); setStep(0); localStorage.setItem('velvet-character-mode', JSON.stringify(value));
        }}>{label}</button>)}
    </div>}
    {!step && tab === 'Личность' && <div className="reference-actions author-entry">
      <button type="button" className="button subtle" disabled={pending || !vision.enabled || (!wizard && !advanced)}
        onClick={() => setAssistant(true)}><Sparkles size={17}/> Помощник создания персонажа</button>
      <small className="muted">{vision.enabled ? 'Обсудите идею или заполните анкету по описанию.' :
        'Помощник доступен в установленном Velvet с локальной моделью Ollama.'}</small>
    </div>}
    {newName !== undefined && <PersonaAssistant creating selected={vision.selected} refresh={vision.refresh}
      profile={{name:newName, age:25, biography:'', greeting:'', interests:'', personality:'', speech:'',
        relationship:'', traits:neutral, description:'', system_prompt:''}}
      close={() => setNewName(undefined)} apply={async profile => {
        await request('/personas', 'POST', profile);
        setNewName(undefined);
        await handle(async () => { await refresh(); });
      }}/>}
    {assistant && <PersonaAssistant selected={vision.selected} refresh={vision.refresh}
      profile={{
        name:form.name, age:form.age, biography:form.biography, greeting:form.greeting, interests:form.interests,
        personality:form.personality, speech:form.speech, relationship:form.relationship, traits:form.traits,
        description:advanced?.description ?? form.description ?? '', system_prompt:advanced?.system_prompt ?? form.system_prompt ?? '',
      }} close={() => setAssistant(false)}
      apply={({description, system_prompt, ...patch}) => {
        update({...patch, ...(wizard ? {description, system_prompt} : {}), confirmed:false});
        if (!wizard) updateAdvanced({description, system_prompt});
        setAssistant(false);
        setError('');
        setNotice('Черновик перенесён. Проверьте поля и сохраните персонажа.');
      }}/>}
    <form onSubmit={event => {
      event.preventDefault();
      if (!validate()) return;
      if (wizard && !step) { setStep(1); return; }
      void handle(async () => {
        if (wizard) {
          await onSave({ ...form, references: mode === 'manual' ? [] : form.references });
        } else if (advanced) {
          const result = await request<Persona>('/personas/' + advanced.id + '?confirmed=' + !!form.confirmed, 'PUT', {
            ...advanced, name: form.name, age: form.age, biography: form.biography, greeting: form.greeting,
            appearance_prompt: form.appearance, visual_style_prompt: form.style, interests: form.interests,
            personality: form.personality, speech: form.speech, relationship: form.relationship, traits: form.traits,
            reference_ids: form.references,
            portrait_reference_id: form.references.includes(advanced.portrait_reference_id ?? '') ? advanced.portrait_reference_id : null,
            avatar_reference_id: form.references.includes(advanced.avatar_reference_id ?? '') ? advanced.avatar_reference_id : null,
          });
          const next = await refresh();
          setForm(next.character ?? blankCharacter);
          setSaved(result);
          setAdvanced(result);
          setNotice('Профиль сохранён.');
          if (directory) setDirectory({ ...directory, items: directory.items.map(item => item.id === result.id ? { ...item, name: result.name } : item) });
        }
        localStorage.removeItem('velvet-character-draft');
      });
    }}>
      {((wizard && !step) || (!wizard && tab === 'Личность')) && <>
        <section className="surface form-section">
          <h2><UserRound size={18} /> Анкета</h2>
          <div className="form-grid">
            <label>Имя<input value={form.name} maxLength={80} required onChange={event => update({ name: event.target.value })} /></label>
            <label>Возраст<input type="number" value={form.age || ''} min={18} max={120} required onChange={event => update({ age: Number(event.target.value) })} /></label>
            {Object.keys(fields).filter(field => wizard || ['biography', 'greeting'].includes(field))
              .map(field => renderField(field as keyof typeof fields))}
            {(wizard || advanced) && <label>Краткое описание<textarea rows={2} maxLength={4000}
              value={advanced?.description ?? form.description ?? ''} onChange={event => {
                const patch = {description:event.target.value};
                if (wizard) update(patch); else updateAdvanced(patch);
              }}/></label>}
          </div>
          {wizard && describe}
        </section>
        {wizard && mode !== 'manual' && references}
        {(wizard || advanced) && <section className="surface form-section">
          <label>System Prompt<textarea rows={5} maxLength={4000} value={advanced?.system_prompt ?? form.system_prompt ?? ''}
            onChange={event => {
              const patch = {system_prompt:event.target.value};
              if (wizard) update(patch); else updateAdvanced(patch);
            }}/></label>
          <p className="muted fine">Инструкции сохраняются в профиле. Демо-чат использует MockProvider.</p>
        </section>}
        <section className="surface form-section">
          <div className="section-title"><h2>Личность</h2><button className="button subtle small" type="button" onClick={() => update({ traits: neutral })}><RotateCcw size={14} /> Сбросить</button></div>
          {!wizard && <div className="form-grid">
            {(['interests', 'personality', 'speech', 'relationship'] as const).map(renderField)}
          </div>}
          <div className="chips">
            <button type="button" onClick={() => update({ traits: { ...neutral, warmth: 82, empathy: 80, romance: 65 } })}>Тёплый собеседник</button>
            <button type="button" onClick={() => update({ traits: { ...neutral, humor: 85, initiative: 75, talkative: 71 } })}>Душа компании</button>
            <button type="button" onClick={() => update({ traits: { ...neutral, seriousness: 78, talkative: 37, independence: 72 } })}>Сдержанный</button>
          </div>
          <div className="form-grid sliders">{Object.entries(traitLabels).map(([key, label]) => {
            const trait = key as Trait;
            return <label key={key}><span>{label} <span aria-hidden="true">{form.traits[trait]}</span></span>
              <input aria-label={label} type="range" min={0} max={100} value={form.traits[trait]}
                onChange={event => update({ traits: { ...form.traits, [trait]: Number(event.target.value) } })} /></label>;
          })}</div>
        </section>
      </>}
      {!wizard && advanced && tab === 'Внешность' && <>
        <section className="surface form-section">
          <div className="avatar-editor">
            <img src={portrait({ ...form, portrait_reference_id: advanced.portrait_reference_id, avatar_reference_id: advanced.avatar_reference_id })} alt="Аватар персонажа" />
            <label>Аватар<select value={advanced.avatar_reference_id ?? ''} onChange={event => updateAdvanced({ avatar_reference_id: event.target.value || null })}>
              <option value="">По умолчанию</option>
              {form.references.map((id, index) => <option key={id} value={id}>Референс {index + 1}</option>)}
            </select></label>
          </div>
          <div className="avatar-editor">
            {advanced.portrait_reference_id && form.references.includes(advanced.portrait_reference_id) &&
              <img src={API+'/references/'+advanced.portrait_reference_id} alt="Портрет для генерации"/>}
            <label>Основной портрет<select value={form.references.includes(advanced.portrait_reference_id || '') ? advanced.portrait_reference_id! : ''}
              onChange={event=>updateAdvanced({portrait_reference_id:event.target.value||null,
                avatar_reference_id: advanced.avatar_reference_id || (!advanced.portrait_reference_id && saved?.reference_ids[0]) || null})}>
              <option value="">Не выбран</option>
              {form.references.map((id,index)=><option key={id} value={id}>Референс {index+1}</option>)}
            </select></label>
          </div>
          <small className="muted">Добавьте фото ниже или выберите кадр в Галерее. Портрет можно подключить вручную в Студии для SDXL.</small>
          {describe}
          <small className="muted">Опишите постоянные черты лица, волосы и телосложение. Одежду можно сохранить отдельно в комплектах.</small>
          <label>Внешность · Appearance Prompt<textarea rows={5} maxLength={4000} value={form.appearance} onChange={event => update({ appearance: event.target.value })} /></label>
          <label>Visual Style Prompt<textarea rows={4} maxLength={4000} value={form.style} onChange={event => update({ style: event.target.value })} /></label>
          {!!advanced.reference_images.length && <p className="muted fine">Пути из JSON: {advanced.reference_images.join(', ')}. Для предпросмотра добавьте фото ниже.</p>}
        </section>
        {references}
        <Outfits items={advanced.outfits || []} set={outfits=>updateAdvanced({outfits})}/>
      </>}
      {!wizard && advanced && tab === 'Модели' && (catalog ? <ModelFields persona={advanced} catalog={catalog} update={updateAdvanced} />
        : <p className={catalogError ? 'error' : 'muted'}>{catalogError || 'Загрузка реестра моделей…'}</p>)}
      {!wizard && advanced && tab === 'Память' && <section className="surface form-section">
        <h2>Память персонажа</h2>
        <label className="check"><input type="checkbox" checked={advanced.memory_config.enabled} onChange={event => updateAdvanced({
          memory_config: { ...advanced.memory_config, enabled: event.target.checked },
        })} /> Использовать память в ответах</label>
        <label className="check"><input type="checkbox" checked={advanced.memory_config.suggest !== false}
          disabled={!advanced.memory_config.enabled} onChange={event => updateAdvanced({
            memory_config: { ...advanced.memory_config, suggest: event.target.checked },
          })}/> Предлагать пересказы и факты для памяти</label>
        <p className="muted fine">После шести текстовых обменов при следующем ответе Ollama отдельно подготовит черновики. Проверьте их в разделе «Память». Нужен лимит от 12 записей. Фотографии и подписи не пересказываются.</p>
        <label>Лимит записей контекста<input type="number" min={0} max={200} required value={advanced.memory_config.max_messages}
          onChange={event => updateAdvanced({ memory_config: { ...advanced.memory_config, max_messages: Number(event.target.value) } })} /></label>
      </section>}
      {wizard && step === 1 && <section className="surface preview-profile">
        <img src={portrait(mode === 'manual' ? { ...form, references: [] } : form)} alt="Предпросмотр портрета" />
        <div><h2>{form.name}, {form.age}</h2><p>{form.appearance}</p><p>{form.biography}</p><p>{form.greeting}</p></div>
      </section>}
      {wizard && step === 1 && state.character && <p className="muted fine">
        <a className="button subtle small" href={API + '/backup'} download><Download size={15} /> Сохранить резервную копию</a>
        {' '}Копия содержит локальные фото и переписку.
      </p>}
      {confirmChange && (!wizard || step === 1) && <label className="check"><input type="checkbox" checked={form.confirmed ?? false}
        onChange={event => update({ confirmed: event.target.checked })} />
        {wizard ? 'Заменить персонажа и очистить связанные чат, память и галерею' : 'Подтверждаю изменения ключевых полей профиля'}</label>}
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="muted" role="status">{notice}</p>}
      <div className="actions">
        <button className="button primary" disabled={pending || (!wizard && !advanced) || (!!confirmChange && (!wizard || !!step) && !form.confirmed)}>
          {wizard && !step ? <><ArrowRight size={17} /> Предпросмотр</> : <><Check size={17} /> Сохранить персонажа</>}
        </button>
        {!wizard && <button className="button subtle" type="button" onClick={() => void handle(async () => setVersions(await request('/character/versions')))}>
          История версий · {state.character?.version}
        </button>}
        {!wizard && <button className="button subtle" type="button" onClick={onReplace}>Заменить персонажа</button>}
      </div>
      {versions && <section className="surface form-section"><h2>Предыдущие версии</h2>
        {versions.length ? versions.map(version => <p key={version.version}>Версия {version.version} · {version.name} · {version.personality || 'Без описания'}</p>)
          : <p className="muted">Предыдущих версий пока нет.</p>}
      </section>}
    </form>
  </div>;
}
