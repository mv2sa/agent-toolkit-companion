import { connectHost } from '@openchamber/sdk';
import {
  applyHostReady,
  mountBadge,
  mountBanner,
  mountButton,
  mountSelect,
  mountTextField,
  type BadgeHandle,
  type BannerHandle,
  type ButtonHandle,
  type SelectHandle,
  type SelectOption,
  type TextFieldHandle,
} from '@openchamber/sdk/ui';
import {
  COMMON_VARIANTS,
  INHERIT_OPTION_ID,
  isValidModelRef,
  joinModelRef,
  splitModelRef,
  type CatalogSnapshot,
  type CompanionStateResponse,
  type ToolkitDoctorState,
  type ToolkitModelsState,
  type UpdateModelResponse,
} from '../contract.ts';

interface ModelCardProps {
  target: string;
  title: string;
  description: string;
  savedModel: string | null;
  catalogModels: readonly string[];
  catalogAvailable: boolean;
  onSave: (target: string, nextModel: string | null) => Promise<void>;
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

function mountModelCard(parent: HTMLElement, initial: ModelCardProps) {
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
  const variantSlot = document.createElement('div');
  controls.append(modelSlot, variantSlot);

  const customSlot = document.createElement('div');
  customSlot.hidden = true;

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  const saveSlot = document.createElement('span');
  const resetSlot = document.createElement('span');
  const inheritSlot = document.createElement('span');
  actions.append(saveSlot, resetSlot, inheritSlot);

  card.append(head, controls, customSlot, actions);
  parent.append(card);

  let props = initial;
  let draftBase: string | null = splitModelRef(initial.savedModel).baseModel;
  let draftVariant: string = splitModelRef(initial.savedModel).variant;
  let customText: string = initial.savedModel ?? '';
  let saving = false;

  const computeCandidate = (): string | null => {
    if (!props.catalogAvailable) {
      const trimmed = customText.trim();
      return trimmed.length === 0 ? null : trimmed;
    }
    return joinModelRef(draftBase, draftVariant);
  };

  const isDirty = (): boolean => computeCandidate() !== props.savedModel;

  const badge: BadgeHandle = mountBadge(badgeSlot, { label: 'Inherits session', tone: 'neutral' });
  const modelSelect: SelectHandle = mountSelect(modelSlot, {
    label: 'Model',
    value: draftBase ?? INHERIT_OPTION_ID,
    options: buildModelOptions(initial.catalogModels, draftBase),
    searchable: true,
    searchPlaceholder: 'Filter provider/model...',
    onChange: (id) => {
      draftBase = id === INHERIT_OPTION_ID ? null : id;
      if (!draftBase) draftVariant = '';
      syncUi();
    },
  });
  const variantSelect: SelectHandle = mountSelect(variantSlot, {
    label: 'Effort / variant',
    value: draftVariant,
    options: buildVariantOptions(draftVariant),
    disabled: !draftBase,
    onChange: (id) => {
      draftVariant = id;
      syncUi();
    },
  });
  const customField: TextFieldHandle = mountTextField(customSlot, {
    label: 'Model (provider/model or provider/model#variant)',
    value: customText,
    placeholder: 'Leave blank to inherit session model',
    mono: true,
    onChange: (val) => {
      customText = val;
      syncUi();
    },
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
      customText = props.savedModel ?? '';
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

    const useSelect = props.catalogAvailable;
    controls.hidden = !useSelect;
    customSlot.hidden = useSelect;

    if (useSelect) {
      modelSelect.update({
        label: 'Model',
        value: draftBase ?? INHERIT_OPTION_ID,
        options: buildModelOptions(props.catalogModels, draftBase),
        searchable: true,
        searchPlaceholder: 'Filter provider/model...',
        disabled: saving,
        onChange: (id) => {
          draftBase = id === INHERIT_OPTION_ID ? null : id;
          if (!draftBase) draftVariant = '';
          syncUi();
        },
      });
      variantSelect.update({
        label: 'Effort / variant',
        value: draftVariant,
        options: buildVariantOptions(draftVariant),
        disabled: saving || !draftBase,
        onChange: (id) => {
          draftVariant = id;
          syncUi();
        },
      });
    } else {
      customField.update({
        label: 'Model (provider/model or provider/model#variant)',
        value: customText,
        placeholder: 'Leave blank to inherit session model',
        mono: true,
        disabled: saving,
        error: valid ? undefined : "Use 'provider/model' or 'provider/model#variant'.",
        onChange: (val) => {
          customText = val;
          syncUi();
        },
      });
    }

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
        customText = props.savedModel ?? '';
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
  }

  syncUi();

  return {
    update(next: ModelCardProps, resetDraftIfClean = true) {
      const wasDirty = isDirty();
      const savedChanged = next.savedModel !== props.savedModel;
      props = next;
      if (savedChanged || (resetDraftIfClean && !wasDirty)) {
        const parts = splitModelRef(next.savedModel);
        draftBase = parts.baseModel;
        draftVariant = parts.variant;
        customText = next.savedModel ?? '';
      }
      syncUi();
    },
    dispose() {
      badge.dispose();
      modelSelect.dispose();
      variantSelect.dispose();
      customField.dispose();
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
      catalogStatusEl.textContent = `Catalog unavailable (${catalog.error}) - manual model entry active`;
    } else {
      catalogStatusEl.textContent = 'Manual model entry active (no models returned by OpenCode)';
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
    const catalogAvailable = catalog.models.length > 0;

    const defaultProps: ModelCardProps = {
      target: 'default',
      title: 'Default session model',
      description: 'Written to `model` in machine.local.jsonc and rendered atomically to opencode.json.',
      savedModel: toolkit.default_model,
      catalogModels: catalog.models,
      catalogAvailable,
      onSave: saveModel,
    };
    if (!defaultCard) defaultCard = mountModelCard(defaultCardSlot, defaultProps);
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
        catalogModels: catalog.models,
        catalogAvailable,
        onSave: saveModel,
      };
      const existing = agentCards.get(agent.id);
      if (!existing) {
        agentCards.set(agent.id, mountModelCard(agentsListEl, cardProps));
      } else {
        existing.update(cardProps);
      }
    }
  }

  let started = false;
  const unready = host.onReady((context) => {
    applyHostReady(context, document.documentElement);
    if (!started) {
      started = true;
      void loadState(false);
    }
  });

  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    disposed = true;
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
    host.dispose();
  });
}

mountApp();
