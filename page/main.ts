import { connectHost } from '@openchamber/sdk';
import {
  applyHostReady,
  filterSelectOptions,
  mountBadge,
  mountBanner,
  mountButton,
  mountList,
  mountSearchField,
  type BadgeHandle,
  type BannerHandle,
  type ButtonHandle,
  type SelectOption,
} from '@openchamber/sdk/ui';
import {
  COMMON_VARIANTS,
  INHERIT_OPTION_ID,
  isValidModelRef,
  joinModelRef,
  splitModelRef,
  summarizePageDirty,
  type CatalogSnapshot,
  type CompanionStateResponse,
  type PageDirtySummary,
  type ToolkitDoctorState,
  type ToolkitModelsState,
  type UpdateModelResponse,
} from '../contract.ts';

interface ModelCardProps {
  target: string;
  title: string;
  description: string;
  savedModel: string | null;
  onSave: (target: string, nextModel: string | null) => Promise<void>;
  onDirtyChange: () => void;
}

function buildModelOptions(catalogModels: readonly string[], currentBase: string | null): SelectOption[] {
  const options: SelectOption[] = [
    { id: INHERIT_OPTION_ID, label: 'Inherit session model', hint: 'No override' },
  ];
  const seen = new Set<string>();
  const add = (id: string, hint?: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const slash = id.indexOf('/');
    const provider = slash === -1 ? '' : id.slice(0, slash);
    const name = slash === -1 ? id : id.slice(slash + 1);
    options.push({ id, label: name, hint: hint ?? provider });
  };
  if (currentBase) add(currentBase);
  for (const id of catalogModels) add(id);
  return options;
}

function buildVariantOptions(currentVariant: string): SelectOption[] {
  const list = [...COMMON_VARIANTS] as string[];
  if (currentVariant && !list.includes(currentVariant)) list.push(currentVariant);
  return list.map((v) => ({
    id: v,
    label: v === '' ? 'Default' : v,
  }));
}

interface ModelChoice {
  trigger: HTMLButtonElement;
  title: string;
  current: string | null;
  onSelect: (id: string) => void;
}

function mountModelPicker() {
  const dialog = document.querySelector<HTMLDialogElement>('#model-picker')!;
  const context = dialog.querySelector<HTMLElement>('#model-picker-context')!;
  const searchSlot = dialog.querySelector<HTMLElement>('#model-search-slot')!;
  const results = dialog.querySelector<HTMLElement>('#model-results')!;
  const viewport = window.visualViewport;
  let choice: ModelChoice | null = null;
  let models: readonly string[] = [];
  let matches: SelectOption[] = [];
  let query = '';
  let keyboard = 0;
  let layoutWidth = 0;
  let layoutHeight = 0;

  const cancel = mountButton(dialog.querySelector('#model-cancel-slot')!, {
    label: 'Cancel', variant: 'outline', onClick: close,
  });
  const search = mountSearchField(searchSlot, {
    label: 'Search or enter model ID',
    placeholder: 'Search or enter provider/model',
    value: '',
    onChange(value) {
      query = value;
      search.update({ value });
      renderResults();
    },
  });
  const input = searchSlot.querySelector('input')!;
  input.autocapitalize = 'none';
  input.setAttribute('autofocus', '');
  const list = mountList(results, {
    items: [], ariaLabel: 'Model search results', emptyText: 'No matching models.', onSelect: select,
  });
  const listbox = results.querySelector<HTMLElement>('[role="listbox"]')!;

  function renderResults() {
    if (!choice) return;
    const selected = choice.current ?? INHERIT_OPTION_ID;
    matches = filterSelectOptions(buildModelOptions(models, choice.current), query);
    const entered = query.trim();
    if (isValidModelRef(entered) && !matches.some(({ id }) => id === entered)) {
      matches.unshift({ id: entered, label: entered, hint: 'Use entered model ID' });
    }
    list.update({
      items: matches.map(({ id, label, hint }) => ({
        id, title: label, subtitle: hint, meta: id === selected ? 'Current' : undefined,
      })),
      selectedId: matches.some(({ id }) => id === selected) ? selected : null,
    });
  }

  function fitViewport() {
    if (!dialog.open) return;
    // The host may already have resized the iframe for the keyboard. Use its
    // inset as a cap on the original height, rather than subtracting it twice.
    if (layoutWidth !== window.innerWidth) {
      layoutWidth = window.innerWidth;
      layoutHeight = window.innerHeight;
    }
    layoutHeight = Math.max(layoutHeight, window.innerHeight);
    const root = document.documentElement;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const keyboardCap = keyboard > 0 && keyboard < layoutHeight ? layoutHeight - keyboard : Infinity;
    const width = Math.min(viewport?.width || root.clientWidth, root.clientWidth - left);
    const height = Math.min(viewport?.height || root.clientHeight, root.clientHeight - top, keyboardCap);
    dialog.style.setProperty('--picker-left', `${left}px`);
    dialog.style.setProperty('--picker-top', `${top}px`);
    dialog.style.setProperty('--picker-width', `${width}px`);
    dialog.style.setProperty('--picker-height', `${height}px`);
  }

  function close() {
    const trigger = choice?.trigger;
    choice = null;
    dialog.close();
    trigger?.setAttribute('aria-expanded', 'false');
    if (trigger?.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
  }

  function select(id: string) {
    const onSelect = choice?.onSelect;
    close();
    onSelect?.(id);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.target === input && event.key === 'Enter' && query.trim() && matches.length > 0) {
      event.preventDefault();
      select(matches.find(({ id }) => id === query.trim())?.id ?? matches[0].id);
    } else if (event.target === input && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && matches.length > 0) {
      event.preventDefault();
      listbox.focus({ preventScroll: true });
      listbox.dispatchEvent(new KeyboardEvent('keydown', { key: event.key }));
    }
  }

  function onCancel(event: Event) {
    event.preventDefault();
    close();
  }

  dialog.addEventListener('keydown', onKeyDown, true);
  dialog.addEventListener('cancel', onCancel);
  window.addEventListener('resize', fitViewport);
  viewport?.addEventListener('resize', fitViewport);
  viewport?.addEventListener('scroll', fitViewport);

  return {
    open(next: ModelChoice) {
      choice = next;
      query = '';
      context.textContent = next.title;
      search.update({ value: '' });
      list.update({ items: [], selectedId: null });
      renderResults();
      layoutWidth = window.innerWidth;
      layoutHeight = window.innerHeight;
      next.trigger.setAttribute('aria-expanded', 'true');
      dialog.showModal();
      fitViewport();
      results.scrollTop = 0;
      input.focus({ preventScroll: true });
    },
    updateCatalog(next: readonly string[]) {
      if (models === next) return;
      models = next;
      if (dialog.open) renderResults();
    },
    updateKeyboard(inset: number) {
      keyboard = inset;
      fitViewport();
    },
    closeFor(trigger: HTMLButtonElement) {
      if (choice?.trigger === trigger) close();
    },
    dispose() {
      close();
      dialog.removeEventListener('keydown', onKeyDown, true);
      dialog.removeEventListener('cancel', onCancel);
      window.removeEventListener('resize', fitViewport);
      viewport?.removeEventListener('resize', fitViewport);
      viewport?.removeEventListener('scroll', fitViewport);
      search.dispose();
      list.dispose();
      cancel.dispose();
    },
  };
}

function appendSelect(parent: HTMLElement, label: string): HTMLSelectElement {
  const field = document.createElement('label');
  field.className = 'oc-sdk oc-sdk-field';
  const caption = document.createElement('span');
  caption.className = 'oc-sdk-field-label';
  caption.textContent = label;
  const select = document.createElement('select');
  select.className = 'oc-sdk-input variant-select';
  field.append(caption, select);
  parent.append(field);
  return select;
}

function syncSelect(select: HTMLSelectElement, options: readonly SelectOption[], value: string) {
  const labels = options.map(({ label, hint }) => hint ? `${label} (${hint})` : label);
  const sameOptions = select.options.length === options.length && options.every((option, index) => {
    const current = select.options[index];
    return current.value === option.id && current.text === labels[index];
  });
  if (!sameOptions) {
    select.replaceChildren(...options.map((option, index) => new Option(labels[index], option.id)));
  }
  if (select.value !== value) select.value = value;
}

function mountModelCard(parent: HTMLElement, initial: ModelCardProps, picker: ReturnType<typeof mountModelPicker>) {
  const card = document.createElement('article');
  card.className = 'card';

  const head = document.createElement('div');
  head.className = 'card-head';
  const titleGroup = document.createElement('div');
  titleGroup.className = 'card-title-group';
  const titleEl = document.createElement('h3');
  titleEl.className = 'card-title';
  const descEl = document.createElement('p');
  descEl.className = 'card-desc';
  titleGroup.append(titleEl, descEl);

  const badgeSlot = document.createElement('div');
  head.append(titleGroup, badgeSlot);

  const controls = document.createElement('div');
  controls.className = 'controls-grid';
  const modelSlot = document.createElement('div');
  modelSlot.className = 'oc-sdk oc-sdk-select';
  const modelLabel = document.createElement('span');
  modelLabel.className = 'oc-sdk-field-label';
  modelLabel.textContent = 'Model';
  const modelTrigger = document.createElement('button');
  modelTrigger.type = 'button';
  modelTrigger.className = 'oc-sdk-trigger model-trigger';
  modelTrigger.setAttribute('aria-haspopup', 'dialog');
  modelTrigger.setAttribute('aria-controls', 'model-picker');
  modelTrigger.setAttribute('aria-expanded', 'false');
  const modelValue = document.createElement('span');
  modelValue.className = 'oc-sdk-trigger-value';
  modelTrigger.append(modelValue);
  modelSlot.append(modelLabel, modelTrigger);
  const variantSlot = document.createElement('div');
  controls.append(modelSlot, variantSlot);

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  const saveSlot = document.createElement('span');
  const resetSlot = document.createElement('span');
  const inheritSlot = document.createElement('span');
  actions.append(saveSlot, resetSlot, inheritSlot);

  card.append(head, controls, actions);
  parent.append(card);

  let props = initial;
  let draftBase: string | null = splitModelRef(initial.savedModel).baseModel;
  let draftVariant: string = splitModelRef(initial.savedModel).variant;
  let saving = false;

  const computeCandidate = (): string | null => joinModelRef(draftBase, draftVariant);

  const isDirty = (): boolean => computeCandidate() !== props.savedModel;

  const badge: BadgeHandle = mountBadge(badgeSlot, { label: 'Inherits session', tone: 'neutral' });
  const variantSelect = appendSelect(variantSlot, 'Effort / variant');
  modelTrigger.addEventListener('click', () => {
    picker.open({
      trigger: modelTrigger,
      title: props.title,
      current: draftBase,
      onSelect(id) {
        const parts = splitModelRef(id === INHERIT_OPTION_ID ? null : id);
        draftBase = parts.baseModel;
        if (!draftBase || parts.variant) draftVariant = parts.variant;
        syncUi();
      },
    });
  });
  variantSelect.addEventListener('change', () => {
    draftVariant = variantSelect.value;
    syncUi();
  });
  const saveBtn: ButtonHandle = mountButton(saveSlot, {
    label: 'Save',
    variant: 'default',
    size: 'sm',
    disabled: true,
    onClick: () => {
      const candidate = computeCandidate();
      if (saving || candidate === props.savedModel) return;
      if (candidate !== null && !isValidModelRef(candidate)) return;
      saving = true;
      syncUi();
      void props.onSave(props.target, candidate).finally(() => {
        saving = false;
        syncUi();
      });
    },
  });
  const resetBtn: ButtonHandle = mountButton(resetSlot, {
    label: 'Reset',
    variant: 'ghost',
    size: 'sm',
    onClick: () => {
      const parts = splitModelRef(props.savedModel);
      draftBase = parts.baseModel;
      draftVariant = parts.variant;
      syncUi();
    },
  });
  const inheritBtn: ButtonHandle = mountButton(inheritSlot, {
    label: 'Use session default',
    variant: 'outline',
    size: 'sm',
    onClick: () => {
      if (saving || props.savedModel === null) return;
      saving = true;
      syncUi();
      void props.onSave(props.target, null).finally(() => {
        saving = false;
        syncUi();
      });
    },
  });

  function syncUi() {
    titleEl.textContent = props.title;
    descEl.textContent = props.description;
    descEl.hidden = !props.description;

    const candidate = computeCandidate();
    const dirty = candidate !== props.savedModel;
    const valid = candidate === null || isValidModelRef(candidate);
    card.dataset.dirty = String(dirty);

    badge.update(
      props.savedModel
        ? { label: props.savedModel, tone: 'info' }
        : { label: 'Inherits session', tone: 'neutral' },
    );

    modelValue.textContent = draftBase ?? 'Inherit session model';
    modelTrigger.setAttribute('aria-label', `Choose model for ${props.title}: ${modelValue.textContent}`);
    modelTrigger.disabled = saving;
    syncSelect(variantSelect, buildVariantOptions(draftVariant), draftVariant);
    variantSelect.disabled = saving || !draftBase;

    saveBtn.update({
      label: saving ? 'Saving...' : 'Save',
      variant: 'default',
      size: 'sm',
      disabled: saving || !dirty || !valid,
      loading: saving,
      onClick: () => {
        const next = computeCandidate();
        if (saving || next === props.savedModel) return;
        if (next !== null && !isValidModelRef(next)) return;
        saving = true;
        syncUi();
        void props.onSave(props.target, next).finally(() => {
          saving = false;
          syncUi();
        });
      },
    });
    resetSlot.hidden = !dirty || saving;
    resetBtn.update({
      label: 'Reset',
      variant: 'ghost',
      size: 'sm',
      disabled: saving,
      onClick: () => {
        const parts = splitModelRef(props.savedModel);
        draftBase = parts.baseModel;
        draftVariant = parts.variant;
        syncUi();
      },
    });
    inheritSlot.hidden = props.savedModel === null;
    inheritBtn.update({
      label: 'Use session default',
      variant: 'outline',
      size: 'sm',
      disabled: saving,
      onClick: () => {
        if (saving || props.savedModel === null) return;
        saving = true;
        syncUi();
        void props.onSave(props.target, null).finally(() => {
          saving = false;
          syncUi();
        });
      },
    });
    props.onDirtyChange();
  }

  syncUi();

  return {
    isDirty,
    title: () => props.title,
    update(next: ModelCardProps, resetDraftIfClean = true) {
      const wasDirty = isDirty();
      const savedChanged = next.savedModel !== props.savedModel;
      props = next;
      if (savedChanged || (resetDraftIfClean && !wasDirty)) {
        const parts = splitModelRef(next.savedModel);
        draftBase = parts.baseModel;
        draftVariant = parts.variant;
      }
      syncUi();
    },
    dispose() {
      badge.dispose();
      picker.closeFor(modelTrigger);
      saveBtn.dispose();
      resetBtn.dispose();
      inheritBtn.dispose();
      card.remove();
    },
  };
}

function mountApp() {
  const bannerSlot = document.querySelector<HTMLElement>('#banner-slot')!;
  const releaseBadgeSlot = document.querySelector<HTMLElement>('#release-badge')!;
  const doctorBadgeSlot = document.querySelector<HTMLElement>('#doctor-badge')!;
  const doctorToggleSlot = document.querySelector<HTMLElement>('#doctor-toggle-slot')!;
  const refreshSlot = document.querySelector<HTMLElement>('#refresh-slot')!;
  const doctorPanel = document.querySelector<HTMLElement>('#doctor-panel')!;
  const doctorSkillsEl = document.querySelector<HTMLElement>('#doctor-skills')!;
  const doctorIssuesWrap = document.querySelector<HTMLElement>('#doctor-issues-wrap')!;
  const doctorIssuesEl = document.querySelector<HTMLUListElement>('#doctor-issues')!;
  const doctorWarningsWrap = document.querySelector<HTMLElement>('#doctor-warnings-wrap')!;
  const doctorWarningsEl = document.querySelector<HTMLUListElement>('#doctor-warnings')!;
  const defaultCardSlot = document.querySelector<HTMLElement>('#default-card-slot')!;
  const agentsListEl = document.querySelector<HTMLElement>('#agents-list')!;
  const catalogStatusEl = document.querySelector<HTMLElement>('#catalog-status')!;
  const catalogRefreshSlot = document.querySelector<HTMLElement>('#catalog-refresh-slot')!;

  const releaseBadge = mountBadge(releaseBadgeSlot, { label: 'Loading...', tone: 'neutral' });
  const doctorBadge = mountBadge(doctorBadgeSlot, { label: 'Checking...', tone: 'neutral' });
  let banner: BannerHandle | null = null;

  let toolkit: ToolkitModelsState | null = null;
  let doctor: ToolkitDoctorState | null = null;
  let catalog: CatalogSnapshot = { models: [], fetchedAt: null, stale: true, loading: true, error: null };
  let errorBanner: string | null = null;
  let showDoctorDetails = false;
  let busy = false;
  let disposed = false;
  let supportsPageDirtyGuard = false;
  let dirtySummary: PageDirtySummary = { dirty: false };

  let defaultCard: ReturnType<typeof mountModelCard> | null = null;
  const agentCards = new Map<string, ReturnType<typeof mountModelCard>>();

  if (window.parent === window) {
    bannerSlot.hidden = false;
    banner = mountBanner(bannerSlot, {
      tone: 'info',
      title: 'Open from OpenChamber',
      body: 'Add this extension in OpenChamber Settings -> Extensions to manage Agent Toolkit models.',
    });
    return;
  }

  const host = connectHost({ requestTimeoutMs: 25_000 });
  const modelPicker = mountModelPicker();

  function syncPageDirty() {
    if (disposed) return;
    const dirtyTargets: string[] = [];
    if (defaultCard?.isDirty()) dirtyTargets.push(defaultCard.title());
    for (const handle of agentCards.values()) {
      if (handle.isDirty()) dirtyTargets.push(handle.title());
    }
    const next = summarizePageDirty(dirtyTargets);
    if (next.dirty === dirtySummary.dirty && next.reason === dirtySummary.reason) return;
    dirtySummary = next;
    host.reportPageDirty(next);
  }

  const doctorToggleBtn = mountButton(doctorToggleSlot, {
    label: 'Doctor details',
    variant: 'ghost',
    size: 'sm',
    onClick: () => {
      showDoctorDetails = !showDoctorDetails;
      render();
    },
  });

  const refreshBtn = mountButton(refreshSlot, {
    label: 'Refresh',
    variant: 'outline',
    size: 'sm',
    onClick: () => { void loadState(true); },
  });

  const catalogRefreshBtn = mountButton(catalogRefreshSlot, {
    label: 'Refresh models',
    variant: 'ghost',
    size: 'xs',
    onClick: () => { void loadCatalog(true); },
  });

  function setBanner(props: { tone: 'info' | 'success' | 'warning' | 'error'; title: string; body?: string } | null) {
    if (!props) {
      bannerSlot.hidden = true;
      return;
    }
    bannerSlot.hidden = false;
    if (!banner) banner = mountBanner(bannerSlot, props);
    else banner.update(props);
  }

  function parseJsonBody(raw: string): unknown {
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  async function saveModel(target: string, nextModel: string | null): Promise<void> {
    try {
      const resp = await host.serviceRequest({
        method: 'POST',
        path: '/model',
        body: JSON.stringify({ target, model: nextModel }),
      });
      const data = parseJsonBody(resp.body) as UpdateModelResponse | { error?: string } | null;
      if (resp.status < 200 || resp.status >= 300 || !data || !('toolkit' in data)) {
        const msg = data && 'error' in data && typeof data.error === 'string'
          ? data.error
          : 'Could not update model.';
        await host.toast({ kind: 'error', message: msg }).catch(() => undefined);
        return;
      }
      toolkit = data.toolkit;
      doctor = data.doctor;
      errorBanner = null;
      render();
      const label = target === 'default' ? 'Default model' : `@${target}`;
      const msg = nextModel ? `${label} set to ${nextModel}` : `${label} now inherits session model`;
      await host.toast({ kind: 'success', message: msg }).catch(() => undefined);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save model change.';
      await host.toast({ kind: 'error', message: msg }).catch(() => undefined);
    }
  }

  async function loadCatalog(force: boolean): Promise<void> {
    if (disposed) return;
    catalog = { ...catalog, loading: true };
    renderCatalogFooter();
    try {
      const resp = await host.serviceRequest({
        method: 'GET',
        path: '/catalog',
        query: force ? { refresh: '1' } : undefined,
      });
      const parsed = parseJsonBody(resp.body);
      if (resp.status >= 200 && resp.status < 300 && parsed && typeof parsed === 'object') {
        catalog = parsed as CatalogSnapshot;
      }
    } catch (err) {
      catalog = { ...catalog, loading: false, error: err instanceof Error ? err.message : 'Model catalog unavailable.' };
    }
    if (!disposed) render();
  }

  async function loadState(alsoRefreshCatalog = false): Promise<void> {
    if (disposed || busy) return;
    busy = true;
    renderHeader();
    try {
      const resp = await host.serviceRequest({ method: 'GET', path: '/state' });
      const data = parseJsonBody(resp.body) as CompanionStateResponse | { error?: string } | null;
      if (resp.status < 200 || resp.status >= 300 || !data || !('toolkit' in data)) {
        errorBanner = data && 'error' in data && typeof data.error === 'string'
          ? data.error
          : 'Could not read Agent Toolkit state.';
      } else {
        toolkit = data.toolkit;
        doctor = data.doctor;
        catalog = data.catalog;
        errorBanner = null;
        if (doctor && (!doctor.ok || doctor.warnings.length > 0)) {
          showDoctorDetails = true;
        }
        if (alsoRefreshCatalog || (catalog.models.length === 0 && !catalog.error)) {
          void loadCatalog(alsoRefreshCatalog);
        }
      }
    } catch (err) {
      errorBanner = err instanceof Error ? err.message : 'Agent Toolkit service is unavailable.';
    } finally {
      busy = false;
      if (!disposed) render();
    }
  }

  function renderHeader() {
    releaseBadge.update({
      label: toolkit?.release_id ? `Release ${toolkit.release_id}` : 'Not installed',
      tone: toolkit?.release_id ? 'neutral' : 'warning',
    });
    if (!doctor) {
      doctorBadge.update({ label: busy ? 'Checking...' : 'Unknown', tone: 'neutral' });
    } else if (!doctor.ok) {
      doctorBadge.update({ label: `${doctor.issues.length} doctor issue${doctor.issues.length === 1 ? '' : 's'}`, tone: 'error' });
    } else if (doctor.warnings.length > 0) {
      doctorBadge.update({ label: `${doctor.warnings.length} warning${doctor.warnings.length === 1 ? '' : 's'}`, tone: 'warning' });
    } else {
      doctorBadge.update({ label: 'Healthy', tone: 'success' });
    }
    doctorToggleBtn.update({
      label: showDoctorDetails ? 'Hide details' : 'Doctor details',
      variant: 'ghost',
      size: 'sm',
      onClick: () => {
        showDoctorDetails = !showDoctorDetails;
        render();
      },
    });
    refreshBtn.update({
      label: busy ? 'Refreshing...' : 'Refresh',
      variant: 'outline',
      size: 'sm',
      disabled: busy,
      loading: busy,
      onClick: () => { void loadState(true); },
    });
  }

  function renderDoctorPanel() {
    doctorPanel.hidden = !showDoctorDetails || !doctor;
    if (!doctor) return;
    const skills = doctor.info.effective_skills ?? [];
    doctorSkillsEl.textContent = skills.length
      ? `Active global skills (${skills.length}): ${skills.join(', ')}`
      : 'No global skills reported.';
    doctorIssuesWrap.hidden = doctor.issues.length === 0;
    doctorIssuesEl.replaceChildren(...doctor.issues.map((item) => {
      const li = document.createElement('li');
      li.textContent = item;
      return li;
    }));
    doctorWarningsWrap.hidden = doctor.warnings.length === 0;
    doctorWarningsEl.replaceChildren(...doctor.warnings.map((item) => {
      const li = document.createElement('li');
      li.textContent = item;
      return li;
    }));
  }

  function renderCatalogFooter() {
    if (catalog.loading && catalog.models.length === 0) {
      catalogStatusEl.textContent = 'Loading available models from OpenCode...';
    } else if (catalog.models.length > 0) {
      catalogStatusEl.textContent = `${catalog.models.length} models loaded from OpenCode${catalog.loading ? ' (refreshing...)' : ''}`;
    } else if (catalog.error) {
      catalogStatusEl.textContent = `Catalog unavailable (${catalog.error}). Enter a model ID in the picker.`;
    } else {
      catalogStatusEl.textContent = 'No models returned by OpenCode. Enter a model ID in the picker.';
    }
    catalogRefreshBtn.update({
      label: catalog.loading ? 'Refreshing...' : 'Refresh models',
      variant: 'ghost',
      size: 'xs',
      disabled: catalog.loading,
      onClick: () => { void loadCatalog(true); },
    });
  }

  function render() {
    renderHeader();
    renderDoctorPanel();
    renderCatalogFooter();

    if (errorBanner) {
      setBanner({ tone: 'error', title: 'Toolkit unavailable', body: errorBanner });
    } else if (doctor && !doctor.ok) {
      setBanner({
        tone: 'error',
        title: 'Toolkit doctor reported issues',
        body: doctor.issues[0] ?? 'Inspect doctor details below.',
      });
    } else if (doctor && doctor.warnings.length > 0) {
      setBanner({
        tone: 'warning',
        title: 'Toolkit doctor warnings',
        body: doctor.warnings[0],
      });
    } else {
      setBanner(null);
    }

    if (!toolkit) return;
    modelPicker.updateCatalog(catalog.models);

    const defaultProps: ModelCardProps = {
      target: 'default',
      title: 'Default session model',
      description: 'Written to `model` in machine.local.jsonc and rendered atomically to opencode.json.',
      savedModel: toolkit.default_model,
      onSave: saveModel,
      onDirtyChange: syncPageDirty,
    };
    if (!defaultCard) defaultCard = mountModelCard(defaultCardSlot, defaultProps, modelPicker);
    else defaultCard.update(defaultProps);

    const activeIds = new Set(toolkit.agents.map((a) => a.id));
    for (const [id, handle] of agentCards) {
      if (!activeIds.has(id)) {
        handle.dispose();
        agentCards.delete(id);
      }
    }
    for (const agent of toolkit.agents) {
      const cardProps: ModelCardProps = {
        target: agent.id,
        title: `@${agent.id}`,
        description: agent.description,
        savedModel: agent.model,
        onSave: saveModel,
        onDirtyChange: syncPageDirty,
      };
      const existing = agentCards.get(agent.id);
      if (!existing) {
        agentCards.set(agent.id, mountModelCard(agentsListEl, cardProps, modelPicker));
      } else {
        existing.update(cardProps);
      }
    }
    syncPageDirty();
  }

  let started = false;
  const unready = host.onReady((context) => {
    applyHostReady(context, document.documentElement);
    supportsPageDirtyGuard = context.features?.pageDirtyGuard === true;
    modelPicker.updateKeyboard(context.device?.keyboard ?? 0);
    if (!started) {
      started = true;
      void loadState(false);
    }
  });

  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (supportsPageDirtyGuard || !dirtySummary.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    disposed = true;
    dirtySummary = { dirty: false };
    host.reportPageDirty({ dirty: false });
    window.removeEventListener('beforeunload', onBeforeUnload);
    unready();
    releaseBadge.dispose();
    doctorBadge.dispose();
    doctorToggleBtn.dispose();
    refreshBtn.dispose();
    catalogRefreshBtn.dispose();
    banner?.dispose();
    defaultCard?.dispose();
    for (const handle of agentCards.values()) handle.dispose();
    agentCards.clear();
    modelPicker.dispose();
    host.dispose();
  });
}

mountApp();
