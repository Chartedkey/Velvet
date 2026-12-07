import { useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Download, ImagePlus, RotateCcw, UserRound, X } from 'lucide-react';
import { API, blankCharacter, neutral, portrait, readDraft, request, traitLabels } from './api';
import type { Character, State, Trait } from './api';

const fields = {
  style: 'Визуальный стиль', appearance: 'Внешность', biography: 'Биография', interests: 'Интересы',
  personality: 'Характер', speech: 'Манера речи', relationship: 'Контекст знакомства', greeting: 'Приветствие',
} as const;

export function Heading({ title, subtitle }: { title: string; subtitle?: string }) {
  return <header className="view-heading"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</header>;
}

export function CharacterEditor({ state, wizard, onSave, onBack, onReplace, refresh }: {
  state: State; wizard: boolean; onSave: (form: Character) => Promise<void>;
  onBack: () => void; onReplace: () => void; refresh: () => Promise<State>;
}) {
  const [form, setForm] = useState<Character>(() => wizard
    ? readDraft('velvet-character-draft', blankCharacter) : state.character ?? blankCharacter);
  const [mode, setMode] = useState(() => wizard ? readDraft('velvet-character-mode', 'manual') : 'photos');
  const [step, setStep] = useState(0);
  const [consent, setConsent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [versions, setVersions] = useState<Character[] | null>(null);
  const keyChanged = !wizard && state.character && (
    ['name', 'age', 'style', 'appearance', 'references'] as const
  ).some(key => JSON.stringify(state.character?.[key]) !== JSON.stringify(form[key]));
  const confirmChange = (wizard && !!state.character) || keyChanged;

  function update(patch: Partial<Character>) {
    const next = { ...form, ...patch };
    setForm(next);
    if (wizard) localStorage.setItem('velvet-character-draft', JSON.stringify(next));
  }

  async function handle(action: () => Promise<void>) {
    setPending(true);
    setError('');
    try { await action(); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Операция не выполнена.'); }
    finally { setPending(false); }
  }

  async function upload(files: FileList) {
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
          const result = await request<{ id: string }>('/references', 'POST', body);
          ids.push(result.id);
        }
      } finally {
        update({ references: ids });
        await refresh();
      }
    });
  }

  function validate() {
    if (!form.name.trim() || !form.greeting.trim() || !Number.isInteger(form.age) || form.age < 18 || form.age > 120) {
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
            await refresh();
          });
        }}><X size={14} /></button>
      </div>)}
      <label className="upload"><ImagePlus size={24} /><span>Добавить фото</span>
        <input aria-label="Добавить фото" type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={!consent || pending}
          onChange={event => { if (event.target.files?.length) void upload(event.target.files); event.target.value = ''; }} />
      </label>
    </div>
  </section>;

  return <div className="view-scroll">
    {wizard && <button className="text-button" onClick={step ? () => setStep(0) : onBack}><ArrowLeft size={16} /> Назад</button>}
    <Heading title={wizard ? 'Создать персонажа' : 'Профиль персонажа'}
      subtitle={wizard ? 'Настройте внешность, характер и историю знакомства.' : 'Изменения влияют на следующие ответы. История чата сохраняется.'} />
    {wizard && <div className="segmented">
      {[['manual', 'Вручную'], ['description', 'Фото и описание'], ['photos', 'Только фото']].map(([value, label]) =>
        <button key={value} type="button" aria-pressed={mode === value} onClick={() => {
          setMode(value); setStep(0); localStorage.setItem('velvet-character-mode', JSON.stringify(value));
        }}>{label}</button>)}
    </div>}
    <form onSubmit={event => {
      event.preventDefault();
      if (!validate()) return;
      if (wizard && !step) { setStep(1); return; }
      void handle(async () => {
        await onSave({ ...form, references: wizard && mode === 'manual' ? [] : form.references });
        localStorage.removeItem('velvet-character-draft');
      });
    }}>
      {(!wizard || !step) && <>
        <section className="surface form-section">
          <h2><UserRound size={18} /> Анкета</h2>
          <div className="form-grid">
            <label>Имя<input value={form.name} maxLength={80} required onChange={event => update({ name: event.target.value })} /></label>
            <label>Возраст<input type="number" value={form.age || ''} min={18} max={120} required onChange={event => update({ age: Number(event.target.value) })} /></label>
            {Object.entries(fields).map(([field, label]) => {
              const key = field as keyof typeof fields;
              return <label key={field}>{label}<textarea value={form[key]} maxLength={key === 'style' ? 100 : 4000} rows={2}
                required={key === 'greeting' || (key === 'appearance' && mode === 'description')}
                onChange={event => update({ [key]: event.target.value })} /></label>;
            })}
          </div>
        </section>
        {mode !== 'manual' && references}
        <section className="surface form-section">
          <div className="section-title"><h2>Личность</h2><button className="button subtle small" type="button" onClick={() => update({ traits: neutral })}><RotateCcw size={14} /> Сбросить</button></div>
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
      <div className="actions">
        <button className="button primary" disabled={pending || (!!confirmChange && (!wizard || !!step) && !form.confirmed)}>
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
