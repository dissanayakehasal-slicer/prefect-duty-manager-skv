import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Activity, AlertTriangle, ArrowDownToLine, ArrowLeftRight, BadgeCheck, BookOpen, Building2,
  CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, ClipboardList,
  Clock3, FileSpreadsheet, FileText, History, Home, KeyRound, LayoutDashboard, LogOut, Menu,
  Moon, MoreHorizontal, Pencil, Plus, Search, Settings as SettingsIcon, Shield, Sun, Trash2,
  Upload, Users, UserRoundCog, X
} from 'lucide-react';
import { recordPayload } from './record-payload.ts';
import { formatPosition } from '../shared/position.ts';

type Role = 'super_admin' | 'admin' | 'duty_editor' | 'visitor';
type Me = { id: string; username: string; role: Role };
type Row = Record<string, any>;
type Section = { id: string; name: string; head?: string | null; co_head?: string | null; head_prefect_id?: string | null; co_head_prefect_id?: string | null };
type Venue = { id: string; name: string; section_id: string | null; min_prefects: number; max_prefects: number; active: number };
type Prefect = { id: string; full_name: string; grade: number; gender: 'M' | 'F' | null; section_id: string | null; position: string | null; active: number };
type Allocation = { id: string; name: string | null; academic_year: string; term: string; status: string; version: number };
type Assignment = { venueId: string; prefectId: string; source: string };

class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly payload: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

const api = async (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) headers.set('content-type', 'application/json');
  const response = await fetch(`/api${path}`, { ...init, headers, credentials: 'include' });
  const type = response.headers.get('content-type') ?? '';
  const payload = type.includes('application/json') ? await response.json() : await response.blob();
  if (!response.ok) throw new ApiError(typeof payload === 'object' && payload && 'error' in payload
    ? String((payload as any).error) : `Request failed (${response.status})`, response.status, payload);
  return payload;
};
const json = (method: string, body?: unknown): RequestInit => ({
  method, ...(body === undefined ? {} : { body: JSON.stringify(body) })
});
const roleLabel: Record<Role, string> = {
  super_admin: 'Super Admin', admin: 'Admin', duty_editor: 'Duty Editor', visitor: 'Visitor'
};
const navItems = [
  { name: 'Dashboard', icon: LayoutDashboard, roles: ['super_admin', 'admin', 'visitor'] },
  { name: 'Prefects', icon: Users, roles: ['super_admin', 'admin', 'duty_editor', 'visitor'] },
  { name: 'Duty Venues', icon: Building2, roles: ['super_admin', 'admin', 'duty_editor', 'visitor'] },
  { name: 'Sections', icon: BookOpen, roles: ['super_admin', 'admin', 'duty_editor', 'visitor'] },
  { name: 'Duty Allocation', icon: ClipboardList, roles: ['super_admin', 'admin', 'duty_editor', 'visitor'] },
  { name: 'Automatic Assignment', icon: Activity, roles: ['super_admin', 'admin', 'duty_editor'] },
  { name: 'Validation Centre', icon: BadgeCheck, roles: ['super_admin', 'admin', 'duty_editor'] },
  { name: 'Head Board', icon: Shield, roles: ['super_admin', 'admin', 'duty_editor', 'visitor'] },
  { name: 'Duty History', icon: History, roles: ['super_admin', 'admin', 'duty_editor', 'visitor'] },
  { name: 'Change History', icon: Clock3, roles: ['super_admin', 'admin'] },
  { name: 'Export Centre', icon: ArrowDownToLine, roles: ['super_admin', 'admin', 'duty_editor'] },
  { name: 'Administration', icon: UserRoundCog, roles: ['super_admin'] },
  { name: 'Settings', icon: SettingsIcon, roles: ['super_admin', 'admin'] }
] as const;
const isWriter = (role: Role) => role === 'admin' || role === 'super_admin';
const canAllocate = (role: Role) => ['super_admin', 'admin', 'duty_editor'].includes(role);
const allocationLabel = (allocation: Allocation) =>
  allocation.name?.trim() || `${allocation.academic_year} · Term ${allocation.term}`;

function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { onLogin(await api('/login', json('POST', { username, password })) as Me); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <main className="login-shell">
    <form className="login-card" onSubmit={submit}>
      <img className="school-logo" src="/logo.png" alt="Sujatha Vidyalaya school logo" />
      <p className="eyebrow">SUJATHA VIDYALAYA</p>
      <h1>Prefect Duty Management</h1>
      <p className="muted">Sign in to manage school duties.</p>
      {error && <div className="error-box" role="alert">{error}</div>}
      <label>Username<input autoComplete="username" required value={username} onChange={e => setUsername(e.target.value)} /></label>
      <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>
      <button className="primary full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <small className="muted">Ask your school administrator for an account.</small>
    </form>
  </main>;
}

function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(true);
  const [connected, setConnected] = useState(false);
  const [page, setPage] = useState('Dashboard');
  const [drawer, setDrawer] = useState(false);
  const [dark, setDark] = useState(() => localStorage.getItem('svpdms-theme') === 'dark');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [prefects, setPrefects] = useState<Prefect[]>([]);
  const [venues, setVenues] = useState<Venue[]>([]);
  const [sections, setSections] = useState<Section[]>([]);
  const [allocations, setAllocations] = useState<Allocation[]>([]);
  const [allocationListTab, setAllocationListTab] = useState<'active' | 'archived'>('active');
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<any>(null);
  const detailRequest = useRef(0);
  const [editingAllocation, setEditingAllocation] = useState(false);
  const [allocationForm, setAllocationForm] = useState({ name: '', academic_year: '', term: '' });
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState<{ table: string; row?: Row } | null>(null);
  const [form, setForm] = useState<Row>({});
  const [selectedVenue, setSelectedVenue] = useState('');
  const [selectedPrefects, setSelectedPrefects] = useState<string[]>([]);
  const [autoMode, setAutoMode] = useState<'full' | 'gaps'>('full');
  const [preview, setPreview] = useState<any>(null);
  const [users, setUsers] = useState<Row[]>([]);
  const [historyRows, setHistoryRows] = useState<Row[]>([]);
  const [auditRows, setAuditRows] = useState<Row[]>([]);
  const [historyPreview, setHistoryPreview] = useState<any>(null);
  const [historyAction, setHistoryAction] = useState<{ kind: string; batch: string } | null>(null);
  const [rewindSeq, setRewindSeq] = useState('');
  const [snapshots, setSnapshots] = useState<Record<string, any>>({});
  const [compareIds, setCompareIds] = useState<[string, string]>(['', '']);
  const [importPreview, setImportPreview] = useState<any>(null);
  const [importPayload, setImportPayload] = useState<{ table: string; key: string; value: string } | null>(null);

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 3500);
  };
  const reload = useCallback(async () => {
    if (!me) return;
    setBusy(true);
    setError('');
    void api('/health').then(() => setConnected(true)).catch(() => setConnected(false));
    try {
      const base = await Promise.all([
        api('/prefects'), api('/venues'), api('/sections'), api('/allocations'),
        isWriter(me.role) ? api('/settings') : Promise.resolve([])
      ]);
      setPrefects(base[0] as Prefect[]);
      setVenues(base[1] as Venue[]);
      setSections(base[2] as Section[]);
      setAllocations(base[3] as Allocation[]);
      setSettings(Object.fromEntries((base[4] as Row[]).map(row => [row.key, row.value])));
      if (['super_admin', 'admin'].includes(me.role)) {
        const [historyData, auditData] = await Promise.all([
          api('/history'), api('/history/audit')
        ]);
        setHistoryRows(historyData as Row[]);
        setAuditRows(auditData as Row[]);
      }
      if (me.role === 'super_admin') setUsers(await api('/users') as Row[]);
    } catch (e) {
      setError((e as Error).message);
    } finally { setBusy(false); }
  }, [me]);
  const reloadDetail = useCallback(async (id = selectedId) => {
    const request = ++detailRequest.current;
    if (!id) { setDetail(null); return; }
    setDetail(null);
    try {
      const result = await api(`/allocations/${id}`);
      if (request === detailRequest.current) setDetail(result);
    } catch (e) { if (request === detailRequest.current) setError((e as Error).message); }
  }, [selectedId]);

  useEffect(() => {
    api('/me').then(value => setMe(value as Me)).catch(() => setMe(null)).finally(() => setChecking(false));
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('svpdms-theme', dark ? 'dark' : 'light');
  }, [dark]);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    if (selectedId) void reloadDetail(selectedId);
    else { detailRequest.current++; setDetail(null); }
  }, [selectedId, reloadDetail]);
  useEffect(() => {
    if (!selectedId) {
      const current = allocations.find(allocation => allocationListTab === 'archived'
        ? allocation.status === 'archived' : allocation.status !== 'archived');
      if (current) setSelectedId(current.id);
    }
  }, [allocations, selectedId, allocationListTab]);
  useEffect(() => { setEditingAllocation(false); }, [selectedId]);
  useEffect(() => {
    const assigned = (detail?.assignments ?? []).filter((x: Assignment) => x.venueId === selectedVenue).map((x: Assignment) => x.prefectId);
    setSelectedPrefects(assigned);
  }, [detail, selectedVenue]);
  useEffect(() => {
    if (page !== 'Duty History' || !allocations.length) return;
    Promise.all(allocations.filter(a => a.status !== 'draft').map(async a => {
      try { return [a.id, await api(`/allocations/${a.id}/snapshot`)] as const; }
      catch { return [a.id, null] as const; }
    })).then(entries => setSnapshots(Object.fromEntries(entries.filter(([, value]) => value))));
  }, [page, allocations]);

  const allowedNav = useMemo(() => navItems.filter(item => (item.roles as readonly string[]).includes(me?.role ?? 'visitor')), [me]);
  const selectedVenueData = venues.find(v => v.id === selectedVenue);
  const pageTitle = page;
  const switchPage = (name: string) => { setPage(name); setDrawer(false); setQuery(''); setError(''); };
  const openManualAssignment = (venueId: string) => {
    setSelectedVenue(venueId);
    setPage('Duty Allocation');
    setDrawer(false);
    setQuery('');
    setError('');
    window.setTimeout(() => {
      document.getElementById('manual-assignment')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      document.getElementById('manual-venue')?.focus({ preventScroll: true });
    }, 0);
  };

  if (checking) return <main className="loading-screen"><span className="spinner" />Loading your workspace…</main>;
  if (!me) return <Login onLogin={user => { setMe(user); setPage('Dashboard'); }} />;

  const logout = async () => {
    try { await api('/logout', json('POST')); } catch { /* Local sign-out remains available. */ }
    setMe(null);
  };
  const openNew = (table: string) => {
    const defaults: Row = table === 'prefects' ? { full_name: '', grade: 12, gender: '', section_id: '', position: '', active: 1 }
      : table === 'venues' ? { name: '', section_id: '', grade: '', min_prefects: 0, max_prefects: 1, active: 1 }
        : { name: '', head_prefect_id: '', co_head_prefect_id: '' };
    setForm(defaults); setModal({ table });
  };
  const openEdit = (table: string, row: Row) => {
    const editable = table === 'prefects'
      ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'class'))
      : row;
    setForm({ ...editable, section_id: editable.section_id ?? '', gender: editable.gender ?? '', grade: editable.grade ?? '', position: editable.position ?? '',
      head_prefect_id: editable.head_prefect_id ?? '', co_head_prefect_id: editable.co_head_prefect_id ?? '' });
    setModal({ table, row });
  };
  const saveRecord = async (event: FormEvent) => {
    event.preventDefault();
    if (!modal) return;
    try {
      const body = recordPayload(modal.table, form);
      await api(`/${modal.table}${modal.row ? `/${modal.row.id}` : ''}`, json(modal.row ? 'PATCH' : 'POST', body));
      setModal(null); notify(modal.row ? 'Changes saved' : 'Record added'); await reload();
    } catch (e) { setError((e as Error).message); }
  };
  const previewPdf = async (id: string) => {
    const tab = window.open('about:blank', '_blank');
    if (!tab) { setError('Allow pop-ups to preview this PDF'); return; }
    try {
      const response = await fetch(`/api/allocations/${id}/export.pdf`, { credentials: 'include' });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error ?? `Preview failed (${response.status})`);
      }
      const url = URL.createObjectURL(await response.blob());
      tab.location.href = url;
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      tab.close();
      setError((e as Error).message);
    }
  };
  const deleteRecord = async (table: string, id: string) => {
    if (!window.confirm('Delete this record? History will retain the change.')) return;
    try { await api(`/${table}/${id}`, { method: 'DELETE' }); notify('Record deleted'); await reload(); }
    catch (e) { setError((e as Error).message); }
  };
  const createAllocation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    try {
      const result = await api('/allocations', json('POST', {
        name: values.get('name'), academic_year: values.get('year'), term: values.get('term')
      })) as { id: string };
      setAllocationListTab('active'); setSelectedId(result.id); setPage('Duty Allocation'); await reload(); notify('Draft duty list created');
    } catch (e) { setError((e as Error).message); }
  };
  const saveAllocationMetadata = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!detail) return;
    try {
      await api(`/allocations/${selectedId}`, json('PATCH', { ...allocationForm, version: detail.version }));
      setEditingAllocation(false);
      await reloadDetail(); await reload();
      notify('Duty list details updated');
    } catch (e) { setError((e as Error).message); }
  };
  const archiveAllocation = async () => {
    if (!detail || !window.confirm('Archive this duty list? It will leave the active list, but assignments, snapshots, and change history will be retained.')) return;
    try {
      await api(`/allocations/${selectedId}`, json('DELETE', { version: detail.version }));
      setAllocations(current => current.map(allocation => allocation.id === selectedId
        ? { ...allocation, status: 'archived', version: detail.version + 1 } : allocation));
      setSelectedId('');
      setDetail(null);
      setPreview(null);
      setAllocationListTab('active');
      await reload();
      notify('Duty list archived');
    } catch (e) { setError((e as Error).message); }
  };
  const permanentlyDeleteAllocation = async () => {
    if (!detail || !window.confirm(
      `Permanently delete "${allocationLabel(detail)}"? Its assignments and saved snapshots will be deleted. An immutable audit entry will remain. This cannot be undone.`
    )) return;
    try {
      await api(`/allocations/${selectedId}/permanent-delete`, json('DELETE', { version: detail.version }));
      setAllocations(current => current.filter(allocation => allocation.id !== selectedId));
      setSelectedId('');
      setDetail(null);
      setPreview(null);
      await reload();
      notify('Duty list permanently deleted');
    } catch (e) { setError((e as Error).message); }
  };
  const makePreview = async () => {
    if (!selectedId) return;
    try { setPreview(await api(`/allocations/${selectedId}/preview`, json('POST', { mode: autoMode }))); }
    catch (e) { setError((e as Error).message); }
  };
  const applyPreview = async () => {
    if (!preview || !selectedId) return;
    const confirmed = detail?.status === 'confirmed';
    if (confirmed && !window.confirm('Apply these changes to the confirmed duty list? The current PDF will update, and its earlier snapshots and history will be preserved.')) return;
    try {
      await api(`/allocations/${selectedId}/apply`, json('POST', { mode: autoMode, version: preview.version, proposed: preview.proposed }));
      setPreview(null); await reloadDetail(); await reload(); notify(confirmed ? 'Confirmed duty list updated' : 'Assignment preview applied');
    } catch (e) { setError((e as Error).message); }
  };
  const saveManual = async () => {
    if (!detail || !selectedVenue) return;
    const confirmed = detail.status === 'confirmed';
    if (confirmed && !window.confirm('Save these changes to the confirmed duty list? The current PDF will update, and its earlier snapshots and history will be preserved.')) return;
    const current = (detail.assignments as Assignment[]).filter(a => a.venueId === selectedVenue).map(a => a.prefectId);
    const add = selectedPrefects.filter(id => !current.includes(id));
    const remove = current.filter(id => !selectedPrefects.includes(id));
    try {
      const request = { version: detail.version, venueId: selectedVenue, add, remove };
      try {
        await api(`/allocations/${selectedId}/assign`, json('POST', request));
      } catch (error) {
        const payload = error instanceof ApiError && error.payload && typeof error.payload === 'object'
          ? error.payload as Row : null;
        if (!payload?.needsOverride) throw error;
        if (!window.confirm(`${(error as Error).message}. Assign anyway and keep the validation warning?`)) return;
        await api(`/allocations/${selectedId}/assign`, json('POST', { ...request, override: true }));
      }
      await reloadDetail(); await reload(); notify(confirmed ? 'Confirmed duty list updated' : 'Manual assignments saved');
    } catch (e) { setError((e as Error).message); }
  };
  const confirmAllocation = async () => {
    if (!detail) return;
    const blockingCodes = new Set(['missing_record', 'inactive_prefect', 'leadership', 'section_leader', 'overstaffed', 'duplicate']);
    const blockers = (detail.issues as Row[]).filter(issue => blockingCodes.has(issue.code));
    if (blockers.length) {
      setError(`Resolve assignment conflicts before confirming: ${blockers.map(issue => issue.message).join('; ')}`);
      return;
    }
    const outstanding = (detail.issues as Row[]).length;
    const prompt = outstanding
      ? `Confirm this duty list with ${outstanding} outstanding validation issue${outstanding === 1 ? '' : 's'}? It will be locked, and unfilled venues will be listed in the snapshot and PDF.`
      : 'Confirm and lock this duty list?';
    if (!window.confirm(prompt)) return;
    try { await api(`/allocations/${selectedId}/confirm`, json('POST', { version: detail.version })); await reloadDetail(); await reload(); notify('Duty list confirmed'); }
    catch (e) { setError((e as Error).message); }
  };
  const download = async (path: string, filename: string) => {
    try {
      const response = await fetch(`/api${path}`, { credentials: 'include' });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error ?? `Download failed (${response.status})`);
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
      URL.revokeObjectURL(url);
    } catch (e) { setError((e as Error).message); }
  };
  const doHistoryAction = async () => {
    if (!historyAction || !historyPreview) return;
    try {
      if (historyAction.kind === 'rewind') await api('/history/rewind', json('POST', { before: historyPreview.before, version: historyPreview.version }));
      else await api(`/history/${historyAction.kind}/${historyAction.batch}`, json('POST', { version: historyPreview.version }));
      setHistoryAction(null); setHistoryPreview(null); await reload(); notify('History action completed');
    } catch (e) { setError((e as Error).message); }
  };
  const startHistoryAction = async (kind: string, batch: string) => {
    try {
      const path = kind === 'rewind' ? `/history/rewind/preview?before=${encodeURIComponent(batch)}`
        : `/history/${kind}/${batch}/preview`;
      setHistoryPreview(await api(path)); setHistoryAction({ kind, batch });
    } catch (e) { setError((e as Error).message); }
  };
  const uploadLogo = async (file?: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try { await api('/assets/logo', json('POST', { image: reader.result })); notify('School logo uploaded'); }
      catch (e) { setError((e as Error).message); }
    };
    reader.onerror = () => setError('Could not read the selected image');
    reader.readAsDataURL(file);
  };
  const previewImport = async (table: string, file?: File) => {
    if (!file) return;
    try {
      let key = 'csv', value: string;
      if (file.name.toLowerCase().endsWith('.xlsx')) {
        key = 'xlsx';
        value = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Could not read workbook'));
          reader.onerror = () => reject(new Error('Could not read workbook'));
          reader.readAsDataURL(file);
        });
      } else {
        value = await file.text();
      }
      const result = await api(`/import/${table}`, json('POST', { [key]: value }));
      setImportPayload({ table, key, value });
      setImportPreview(result);
      setError('');
    } catch (e) { setError((e as Error).message); }
  };
  const confirmImport = async () => {
    if (!importPayload || importPreview?.errors?.length) return;
    try {
      const result = await api(`/import/${importPayload.table}`, json('POST', {
        [importPayload.key]: importPayload.value, confirm: true
      }));
      setImportPreview(null); setImportPayload(null); await reload();
      notify(`${result.imported} records imported`);
    } catch (e) { setError((e as Error).message); }
  };
  const saveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    try {
      await api('/settings', json('PUT', Object.fromEntries(['school_name', 'academic_year', 'term'].map(key => [key, values.get(key)]))));
      await reload(); notify('Settings saved');
    } catch (e) { setError((e as Error).message); }
  };
  const saveUsername = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    try {
      const result = await api('/me', json('PATCH', { username: values.get('username'), current: values.get('current') })) as { username: string };
      setMe(current => current ? { ...current, username: result.username } : current);
      const currentPassword = form.elements.namedItem('current');
      if (currentPassword instanceof HTMLInputElement) currentPassword.value = '';
      notify('Username updated');
    } catch (e) { setError((e as Error).message); }
  };
  const savePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    try { await api('/password', json('POST', { current: values.get('current'), password: values.get('password') })); setMe(null); notify('Password updated; sign in again'); }
    catch (e) { setError((e as Error).message); }
  };
  const saveUser = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    try {
      await api('/users', json('POST', { username: values.get('username'), password: values.get('password'), role: values.get('role') }));
      await reload(); notify('Account created'); event.currentTarget.reset();
    } catch (e) { setError((e as Error).message); }
  };
  const updateUser = async (user: Row, change: Row) => {
    const password = change.password ?? (window.prompt(`New password for ${user.username} (10+ characters):`) || '');
    if (change.password === undefined && !password) return;
    try {
      await api(`/users/${user.id}`, json('PATCH', change.active !== undefined ? { active: change.active } : { password }));
      await reload(); notify(change.active === false ? 'Account disabled' : change.active === true ? 'Account enabled' : 'Password reset');
    } catch (e) { setError((e as Error).message); }
  };
  const filterRows = <T extends Row>(rows: T[], keys: string[]) => rows.filter(row =>
    keys.some(key => String(row[key] ?? '').toLowerCase().includes(query.toLowerCase())));
  const allocationIssues = detail?.issues ?? [];
  const content = () => {
    if (busy && !prefects.length && !venues.length) return <div className="state-card"><span className="spinner" />Loading school data…</div>;
    if (page === 'Dashboard') {
      const activePrefects = prefects.filter(p => p.active).length;
      const activeVenues = venues.filter(v => v.active).length;
      const activeAllocations = allocations.filter(a => a.status !== 'archived');
      const warnings = detail?.issues?.filter((issue: Row) => issue.severity === 'critical').length ?? 0;
      return <>
        <div className="welcome-row"><div><p className="eyebrow">OVERVIEW</p><h2>Good day, {me.username}</h2><p className="muted">Here’s the current prefect duty picture.</p></div>
          <button className="secondary" onClick={() => void reload()}><Activity size={16} /> Refresh</button></div>
        <div className="stat-grid">
          <Stat label="Active prefects" value={activePrefects} icon={Users} detail={`${prefects.length - activePrefects} inactive`} />
          <Stat label="Active venues" value={activeVenues} icon={Building2} detail={`${venues.length} in register`} />
          <Stat label="Sections" value={sections.length} icon={BookOpen} detail="School sections" />
          <Stat label="Duty lists" value={allocations.filter(a => a.status !== 'archived').length} icon={ClipboardList} detail={`${allocations.filter(a => a.status === 'confirmed').length} confirmed`} />
        </div>
        <div className="dashboard-grid">
          <section className="panel"><div className="panel-head"><div><h3>Duty readiness</h3><p className="muted">Latest allocation validation</p></div><BadgeCheck size={19} /></div>
            {activeAllocations.length ? <><label className="compact-label">Duty list<select value={selectedId} onChange={e => setSelectedId(e.target.value)}>{activeAllocations.map(a => <option key={a.id} value={a.id}>{allocationLabel(a)} · {a.status}</option>)}</select></label>
              <div className={`notice ${warnings ? 'notice-warn' : 'notice-ok'}`}><AlertTriangle size={17} />{detail ? `${warnings} critical issue${warnings === 1 ? '' : 's'} in the selected list` : 'Loading validation…'}</div>
            </> : <Empty title="No duty lists yet" message="Create a draft from Duty Allocation when you are ready." />}
          </section>
          <section className="panel"><div className="panel-head"><div><h3>Quick actions</h3><p className="muted">Jump to common tasks</p></div><MoreHorizontal size={19} /></div>
            <div className="quick-actions">
              <button onClick={() => switchPage('Prefects')}><Users size={17} />View prefects<ChevronRight size={15} /></button>
              {canAllocate(me.role) && <button onClick={() => switchPage('Duty Allocation')}><ClipboardList size={17} />Manage duty list<ChevronRight size={15} /></button>}
              {isWriter(me.role) && <button onClick={() => switchPage('Settings')}><SettingsIcon size={17} />School settings<ChevronRight size={15} /></button>}
              {canAllocate(me.role) && <button onClick={() => switchPage('Validation Centre')}><BadgeCheck size={17} />Review validation<ChevronRight size={15} /></button>}
            </div>
          </section>
        </div>
        <div className="panel"><div className="panel-head"><div><h3>Recent duty lists</h3><p className="muted">Draft and confirmed allocations</p></div><button className="text-button" onClick={() => switchPage('Duty History')}>View history <ChevronRight size={14} /></button></div>
          <AllocationList rows={allocations.filter(a => a.status !== 'archived').slice(0, 5)} onSelect={id => { setSelectedId(id); switchPage('Duty Allocation'); }} />
        </div>
      </>;
    }
    if (['Prefects', 'Duty Venues', 'Sections', 'Head Board'].includes(page)) {
      const table = page === 'Prefects' || page === 'Head Board' ? 'prefects' : page === 'Duty Venues' ? 'venues' : 'sections';
      const source = table === 'prefects' ? page === 'Head Board' ? prefects.filter(p => p.position) : prefects
        : table === 'venues' ? venues : sections;
      const columns: Record<string, string[]> = {
        prefects: ['full_name', 'grade', 'gender', 'section_id', 'position', 'active'],
        venues: ['name', 'section_id', 'grade', 'min_prefects', 'max_prefects', 'active'],
        sections: ['name', 'head', 'co_head']
      };
      const labels: Record<string, string> = { full_name: 'Prefect', grade: 'Grade', gender: 'Gender', section_id: 'Section', position: 'Head Board position', active: 'Active', name: 'Name', head: 'Section head prefect', co_head: 'Co-head prefect', min_prefects: 'Minimum', max_prefects: 'Capacity' };
      const rows: Row[] = table === 'prefects' ? filterRows(source as Prefect[], ['full_name', 'gender', 'position'])
        : table === 'venues' ? filterRows(source as Venue[], ['name'])
          : filterRows(source as Section[], ['name', 'head', 'co_head']);
      return <section className="panel">
        <div className="panel-head"><div><h3>{page}</h3><p className="muted">{rows.length} records</p></div>
          <div className="toolbar">{page !== 'Head Board' && <SearchInput value={query} onChange={setQuery} />}
            {isWriter(me.role) && page !== 'Head Board' && <button className="primary" onClick={() => openNew(table)}><Plus size={16} />Add {table === 'prefects' ? 'prefect' : table === 'venues' ? 'venue' : 'section'}</button>}
          </div>
        </div>
        <div className="table-wrap"><table><thead><tr>{columns[table].map(column => <th key={column}>{labels[column]}</th>)}{isWriter(me.role) && page !== 'Head Board' && <th />}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.id}>{columns[table].map(column => <td key={column}>{column === 'active' ? <span className={`pill ${row[column] ? 'green' : 'gray'}`}>{row[column] ? 'Active' : 'Inactive'}</span>
            : column === 'gender' ? row.gender === 'M' ? 'Male' : row.gender === 'F' ? 'Female' : '—'
              : column === 'section_id' ? sections.find(section => section.id === row[column])?.name ?? '—'
              : column === 'position' ? formatPosition(row[column]) || '—' : row[column] ?? '—'}</td>)}
            {isWriter(me.role) && page !== 'Head Board' && <td className="row-actions"><button title="Edit" onClick={() => openEdit(table, row)}><Pencil size={15} /></button><button title="Delete" onClick={() => void deleteRecord(table, row.id)}><Trash2 size={15} /></button></td>}
          </tr>)}</tbody></table>
          {!rows.length && <Empty title="Nothing here yet" message={query ? 'Try another search.' : 'Add a record to get started.'} />}
        </div>
      </section>;
    }
    if (['Duty Allocation', 'Automatic Assignment', 'Validation Centre'].includes(page)) {
      const blockingCodes = new Set(['missing_record', 'inactive_prefect', 'leadership', 'section_leader', 'overstaffed', 'duplicate']);
      const confirmBlockers = allocationIssues.filter((issue: Row) => blockingCodes.has(issue.code));
      const leaderSectionIds = new Map<string, string>();
      const leaderRoles = new Map<string, string>();
      for (const section of sections) {
        if (section.head_prefect_id) {
          leaderSectionIds.set(section.head_prefect_id, section.id);
          leaderRoles.set(section.head_prefect_id, 'Section Head');
        }
        if (section.co_head_prefect_id && !leaderRoles.has(section.co_head_prefect_id)) {
          leaderSectionIds.set(section.co_head_prefect_id, section.id);
          leaderRoles.set(section.co_head_prefect_id, 'Section Co-head');
        }
      }
      const venueLoads = venues.filter(v => v.active).map(venue => ({
        venue,
        assigned: (detail?.assignments as Assignment[] ?? []).filter(a => a.venueId === venue.id).length
      }));
      const venuesNeedingPrefects = venueLoads.filter(({ venue, assigned }) => assigned === 0 || assigned < venue.min_prefects);
      const manualCandidates = selectedVenue ? prefects.filter(p => {
        const alreadyAtVenue = (detail?.assignments as Assignment[] ?? []).some(a => a.prefectId === p.id && a.venueId === selectedVenue);
        return (!leaderSectionIds.has(p.id) || alreadyAtVenue)
          && (p.active || alreadyAtVenue)
          && `${p.full_name} ${p.grade}`.toLowerCase().includes(query.toLowerCase());
      })
        .sort((a, b) => {
          const sectionId = venues.find(venue => venue.id === selectedVenue)?.section_id;
          const aSection = leaderSectionIds.get(a.id) ?? a.section_id;
          const bSection = leaderSectionIds.get(b.id) ?? b.section_id;
          const aHead = leaderSectionIds.has(a.id) && aSection === sectionId && sectionId != null;
          const bHead = leaderSectionIds.has(b.id) && bSection === sectionId && sectionId != null;
          return Number(bHead) - Number(aHead)
            || Number(bSection === sectionId && sectionId != null) - Number(aSection === sectionId && sectionId != null)
            || b.grade - a.grade || Number(b.gender === 'M') - Number(a.gender === 'M')
            || a.full_name.localeCompare(b.full_name);
        }) : [];
      const venueAssignments = (detail?.assignments as Assignment[] ?? []).filter(a => a.venueId === selectedVenue);
      const hasManualChanges = selectedPrefects.length !== venueAssignments.length
        || selectedPrefects.some(id => !venueAssignments.some(a => a.prefectId === id));
      return <div className="stack">
        <section className="panel"><div className="panel-head"><div><h3>Duty lists</h3><p className="muted">Create, select and manage allocation drafts.</p></div>
          {canAllocate(me.role) && <form className="inline-create" onSubmit={createAllocation}><input className="allocation-name-input" name="name" maxLength={100} placeholder="Optional list name" aria-label="Optional list name" /><input name="year" required maxLength={20} placeholder="Academic year" defaultValue={settings.academic_year ?? ''} aria-label="Academic year" /><input name="term" required maxLength={20} placeholder="Term" defaultValue={settings.term ?? ''} aria-label="Term" /><button className="primary"><Plus size={15} />New draft</button></form>}
        </div>
          <div className="allocation-tabs" role="tablist" aria-label="Duty list status">
            <button type="button" className={allocationListTab === 'active' ? 'primary' : 'secondary'} role="tab" aria-selected={allocationListTab === 'active'}
              onClick={() => { setAllocationListTab('active'); setSelectedId(''); }}>Active ({allocations.filter(a => a.status !== 'archived').length})</button>
            <button type="button" className={allocationListTab === 'archived' ? 'primary' : 'secondary'} role="tab" aria-selected={allocationListTab === 'archived'}
              onClick={() => { setAllocationListTab('archived'); setSelectedId(''); }}>Archived ({allocations.filter(a => a.status === 'archived').length})</button>
          </div>
          <AllocationList rows={allocations.filter(a => allocationListTab === 'archived'
            ? a.status === 'archived' : a.status !== 'archived')} selected={selectedId} onSelect={setSelectedId}
            emptyMessage={allocationListTab === 'archived' ? 'Archived duty lists will appear here.' : 'Draft and confirmed lists will appear here.'} />
        </section>
        {selectedId && detail?.id === selectedId && <section className="panel">
          {editingAllocation ? <form className="panel-head allocation-edit-form" onSubmit={saveAllocationMetadata}>
            <div><h3>Edit duty list</h3><p className="muted">Update its name, academic year and term.</p></div>
            <input aria-label="Optional list name" maxLength={100} placeholder="Optional list name" value={allocationForm.name} onChange={event => setAllocationForm(current => ({ ...current, name: event.target.value }))} />
            <input aria-label="Academic year" required maxLength={20} value={allocationForm.academic_year} onChange={event => setAllocationForm(current => ({ ...current, academic_year: event.target.value }))} />
            <input aria-label="Term" required maxLength={20} value={allocationForm.term} onChange={event => setAllocationForm(current => ({ ...current, term: event.target.value }))} />
            <button type="button" className="secondary" onClick={() => setEditingAllocation(false)}>Cancel</button>
            <button className="primary"><Check size={15} />Save</button>
          </form> : <div className="panel-head"><div><h3>{allocationLabel(detail)}</h3><p className="muted">{detail.academic_year} · Term {detail.term} · {detail.status} · Version {detail.version}</p></div>
            <div className="allocation-actions">
              {canAllocate(me.role) && detail.status === 'draft' && <button className="secondary" onClick={() => { setAllocationForm({ name: detail.name ?? '', academic_year: detail.academic_year, term: detail.term }); setEditingAllocation(true); }}><Pencil size={15} />Edit list</button>}
              {canAllocate(me.role) && detail.status !== 'archived' && <button className="secondary" onClick={() => void archiveAllocation()}><Trash2 size={15} />Archive</button>}
              {canAllocate(me.role) && <button className="primary danger" onClick={() => void permanentlyDeleteAllocation()}><Trash2 size={15} />Delete permanently</button>}
              {detail.status === 'draft' && canAllocate(me.role) && <button className="primary" onClick={() => void confirmAllocation()}><Check size={16} />{allocationIssues.length && !confirmBlockers.length ? 'Confirm with issues' : 'Confirm duty list'}</button>}
            </div>
          </div>}
          {detail.status === 'draft' && <div className="notice notice-info">Draft changes are saved as you make them. You can confirm with unfilled venues.</div>}
          {detail.status === 'confirmed' && canAllocate(me.role) && <div className="notice notice-info">Edits to this confirmed list save immediately. Its current PDF is updated while earlier snapshots and change history are preserved.</div>}
          {page === 'Automatic Assignment' && <div className="subpanel">
            <div className="toolbar"><label className="compact-label">Assignment mode<select value={autoMode} onChange={e => { setAutoMode(e.target.value as 'full' | 'gaps'); setPreview(null); }}><option value="full">Automatic assignment</option><option value="gaps">Auto Fill Gaps</option></select></label>
              <button className="primary" disabled={!canAllocate(me.role) || detail.status === 'archived'} onClick={() => void makePreview()}>Preview assignment</button></div>
            {preview && <><div className="notice notice-info">Preview: {preview.proposed.length} proposed assignments, {preview.vacancies.length} vacancies. No changes are saved yet.</div>
              {!!leaderRoles.size && <div className="notice notice-info">Section Heads and Co-heads are reserved for leadership and won’t be assigned to duty venues. They will appear separately in the exported PDF.</div>}
              <PreviewRows rows={preview.proposed} prefects={prefects} venues={venues} />
              {canAllocate(me.role) && <button className="primary" disabled={detail.status === 'archived' || detail.version !== preview.version} onClick={() => void applyPreview()}>{detail.status === 'confirmed' ? 'Apply changes to confirmed list' : 'Confirm and apply preview'}</button>}
            </>}
          </div>}
          {page === 'Validation Centre' && <div className="issue-list">
            {!allocationIssues.length && <div className="notice notice-ok"><Check size={16} />No validation issues.</div>}
            {allocationIssues.map((issue: Row, i: number) => <div className={`issue ${issue.severity}`} key={`${issue.code}-${i}`}><AlertTriangle size={17} /><div><strong>{issue.message}</strong><p>{issue.fix ?? 'Review the affected assignment.'}</p></div><span className="pill">{issue.severity}</span>
              {canAllocate(me.role) && detail.status !== 'archived' && ['empty', 'understaffed'].includes(issue.code) && issue.venueId && <button className="secondary" onClick={() => openManualAssignment(issue.venueId)}>Assign prefects</button>}
            </div>)}
          </div>}
          {page === 'Duty Allocation' && <div className="allocation-workspace">
            <div className="panel-inner"><div className="panel-head"><div><h4>Assignments</h4><p className="muted">{detail.assignments.length} prefects assigned</p></div><span className={`pill ${detail.status === 'confirmed' ? 'green' : 'amber'}`}>{detail.status}</span></div>
              {venuesNeedingPrefects.length > 0 && <div className="subpanel vacancy-panel">
                <div><h4>Venues needing prefects</h4><p className="muted">Choose a venue to manually select available prefects.</p></div>
                <div className="quick-actions">{venuesNeedingPrefects.map(({ venue, assigned }) => <button key={venue.id} disabled={detail.status === 'archived' || !canAllocate(me.role)} onClick={() => openManualAssignment(venue.id)}>
                  <Building2 size={16} /><span>{venue.name}<small>{assigned} / {venue.max_prefects} assigned</small></span><strong>Assign prefects</strong><ChevronRight size={14} />
                </button>)}</div>
              </div>}
              <div className="table-wrap"><table><thead><tr><th>Venue</th><th>Prefect</th><th>Grade</th><th>Type</th>{canAllocate(me.role) && detail.status !== 'archived' && <th>Actions</th>}</tr></thead><tbody>
                {(detail.assignments as Assignment[]).map((assignment, i) => {
                  const person = prefects.find(p => p.id === assignment.prefectId), place = venues.find(v => v.id === assignment.venueId);
                  return <tr key={`${assignment.prefectId}-${assignment.venueId}-${i}`}><td>{place?.name ?? 'Unavailable'}</td><td>{person?.full_name ?? assignment.prefectId}</td><td>{person?.grade ?? '—'}</td><td>{assignment.source}</td>
                    {canAllocate(me.role) && detail.status !== 'archived' && <td><button className="secondary" onClick={() => openManualAssignment(assignment.venueId)}><Pencil size={14} />Edit venue</button></td>}
                  </tr>;
                })}
              </tbody></table>{!detail.assignments.length && <Empty title="No assignments yet" message="Add prefects manually or use Automatic Assignment." />}</div>
            </div>
            {canAllocate(me.role) && detail.status !== 'archived' && <div className="manual-panel">
              <div id="manual-assignment"><h4>Edit assignments</h4><p className="muted">Choose Edit venue beside a duty, or select a venue below to add or remove prefects. Existing duties are never moved automatically.</p></div>
                <SearchInput value={query} onChange={setQuery} />
              <label>Venue<select id="manual-venue" value={selectedVenue} onChange={e => setSelectedVenue(e.target.value)}><option value="">Choose a venue</option>{venues.filter(v => v.active).map(v => <option key={v.id} value={v.id}>{v.name} · max {v.max_prefects}</option>)}</select></label>
              {selectedVenueData && <>
                <div className="capacity-line"><span>Capacity</span><strong>{selectedPrefects.length} / {selectedVenueData.max_prefects}</strong></div>
                <div className="prefect-picker">{manualCandidates.map(person => {
                  const assignedElsewhere = (detail.assignments as Assignment[]).some(a => a.prefectId === person.id && a.venueId !== selectedVenue);
                  const chosen = selectedPrefects.includes(person.id);
                  return <label className={`picker-row ${assignedElsewhere ? 'disabled' : ''}`} key={person.id}>
                    <input type="checkbox" checked={chosen} disabled={assignedElsewhere || Boolean(person.position) || (leaderSectionIds.has(person.id) && !chosen)} onChange={e => setSelectedPrefects(current => e.target.checked ? [...current, person.id] : current.filter(id => id !== person.id))} />
                    <span>{person.full_name}<small>{leaderRoles.has(person.id) ? `${leaderRoles.get(person.id)} · ` : ''}Grade {person.grade}{person.position ? ` · ${formatPosition(person.position)}` : ''}</small></span>
                    {assignedElsewhere && <small>Assigned elsewhere</small>}
                  </label>;
                })}{!manualCandidates.length && <Empty title={prefects.some(p => p.active && !p.position && !leaderSectionIds.has(p.id)) ? 'No matching prefects' : 'No active prefects to assign'} message="Add or activate a prefect in Prefects, then return here." />}</div>
                <button className="primary" disabled={!hasManualChanges || selectedPrefects.length > selectedVenueData.max_prefects} onClick={() => void saveManual()}>Save assignments</button>
              </>}
            </div>}
          </div>}
        </section>}
        {selectedId && detail?.id !== selectedId && <div className="state-card"><span className="spinner" />Loading duty list…</div>}
      </div>;
    }
    if (page === 'Duty History') {
      const confirmed = allocations.filter(a => a.status === 'confirmed'
        || (a.status === 'archived' && Boolean(snapshots[a.id])));
      const left = snapshots[compareIds[0]], right = snapshots[compareIds[1]];
      const summary = (s: any) => `${s?.duties?.length ?? 0} assigned duties · ${s?.unfilled_venues?.length ?? 0} unfilled venues · ${s?.head_board?.length ?? 0} Head Board members`;
      const dutyKey = (duty: Row) => `${duty.section ?? 'Independent'}|${duty.venue}|${duty.name}|${duty.grade}|${duty.position}|${duty.source}`;
      const leftDuties = new Map<string, Row>((left?.duties ?? []).map((duty: Row) => [dutyKey(duty), duty] as [string, Row]));
      const rightDuties = new Map<string, Row>((right?.duties ?? []).map((duty: Row) => [dutyKey(duty), duty] as [string, Row]));
      const removedDuties = [...leftDuties].filter(([key]) => !rightDuties.has(key)).map(([, duty]) => duty);
      const addedDuties = [...rightDuties].filter(([key]) => !leftDuties.has(key)).map(([, duty]) => duty);
      return <div className="stack"><section className="panel"><div className="panel-head"><div><h3>Past duty lists</h3><p className="muted">Confirmed lists use their frozen name, grade and position snapshot.</p></div><SearchInput value={query} onChange={setQuery} /></div>
          <AllocationList rows={confirmed.filter(a => `${a.name ?? ''} ${a.academic_year} ${a.term}`.toLowerCase().includes(query.toLowerCase()))}
            emptyMessage="Confirmed duty lists will appear here." onSelect={id => {
            const allocation = allocations.find(item => item.id === id);
            setAllocationListTab(allocation?.status === 'archived' ? 'archived' : 'active');
            setSelectedId(id); switchPage('Duty Allocation');
          }} />
          {confirmed.map(a => snapshots[a.id] && <div className="history-card" key={a.id}><div><strong>{allocationLabel(a)}</strong><p className="muted">{summary(snapshots[a.id])}</p></div>
            {isWriter(me.role) && <button className="secondary" onClick={() => void download(`/allocations/${a.id}/export.csv`, `duty-list-${a.academic_year}-${a.term}.csv`)}><ArrowDownToLine size={15} />CSV</button>}
            {me.role !== 'visitor' && <button className="secondary" onClick={() => void previewPdf(a.id)}><FileText size={15} />Preview PDF</button>}
            {me.role !== 'visitor' && <button className="secondary" onClick={() => void download(`/allocations/${a.id}/export.pdf`, `duty-list-${a.academic_year}-${a.term}.pdf`)}><ArrowDownToLine size={15} />PDF</button>}
          </div>)}
        </section>
        {confirmed.length > 1 && <section className="panel"><div className="panel-head"><div><h3>Compare snapshots</h3><p className="muted">Compare frozen totals for two confirmed terms.</p></div><ArrowLeftRight size={18} /></div>
          <div className="compare-select"><select value={compareIds[0]} onChange={e => setCompareIds([e.target.value, compareIds[1]])}><option value="">First list</option>{confirmed.map(a => <option key={a.id} value={a.id}>{allocationLabel(a)}</option>)}</select>
            <ArrowLeftRight size={16} /><select value={compareIds[1]} onChange={e => setCompareIds([compareIds[0], e.target.value])}><option value="">Second list</option>{confirmed.map(a => <option key={a.id} value={a.id}>{allocationLabel(a)}</option>)}</select></div>
          {left && right && <><div className="compare-result"><p>{summary(left)}</p><ChevronRight size={16} /><p>{summary(right)}</p></div>
            <div className="diff-summary"><span className="pill green">{addedDuties.length} added</span><span className="pill amber">{removedDuties.length} removed</span></div>
            {(addedDuties.length > 0 || removedDuties.length > 0) && <div className="preview-change-list duty-diff">
              {addedDuties.map((duty: Row, i: number) => <div key={`add-${i}`}><strong>Added</strong><span>{duty.venue} · {duty.name}</span></div>)}
              {removedDuties.map((duty: Row, i: number) => <div key={`remove-${i}`}><strong>Removed</strong><span>{duty.venue} · {duty.name}</span></div>)}
            </div>}
          </>}
        </section>}</div>;
    }
    if (page === 'Change History') {
      const batches = historyRows.filter((row, index, rows) => rows.findIndex(item => item.batch_id === row.batch_id) === index);
      return <div className="stack">
      <section className="panel"><div className="panel-head"><div><h3>Change history</h3><p className="muted">Append-only records of data changes. Retained indefinitely.</p></div><button className="secondary" onClick={() => void reload()}><Activity size={15} />Refresh</button></div>
        <div className="table-wrap"><table><thead><tr><th>When</th><th>By</th><th>Area</th><th>Change type</th><th>Record</th><th>History action</th></tr></thead><tbody>
          {batches.map(row => {
            const lastAction = row.history_action ?? historyRows.filter(item => item.reverts_batch === row.batch_id).sort((a, b) => b.seq - a.seq)[0]?.category;
            const action = lastAction === 'undo' ? 'redo' : 'undo';
            return <tr key={row.batch_id}><td>{new Date(row.at.replace(' ', 'T') + 'Z').toLocaleString()}</td><td>{row.username ?? 'System'}</td><td>{row.table_name}</td>
              <td><span className="pill">{row.category}</span></td><td>{row.record_id}</td><td className="row-actions">
                {!['undo', 'redo', 'rewind'].includes(row.category) && <button title={`${action} batch`} onClick={() => void startHistoryAction(action, row.batch_id)}>{action === 'redo' ? <ChevronRight size={15} /> : <History size={15} />}</button>}
              </td></tr>;
          })}
        </tbody></table>{!historyRows.length && <Empty title="No changes recorded" message="Updates will appear here." />}</div>
      </section>
      <section className="panel"><div className="panel-head"><div><h3>Audit log</h3><p className="muted">Read-only security and account events.</p></div></div>
        <div className="table-wrap"><table><thead><tr><th>When</th><th>User</th><th>Action</th><th>Entity</th><th>Result</th></tr></thead><tbody>
          {auditRows.map(row => <tr key={row.id}><td>{new Date(row.at.replace(' ', 'T') + 'Z').toLocaleString()}</td><td>{row.username ?? 'Anonymous'}</td><td>{row.action}</td><td>{row.entity ?? '—'}</td><td>{row.result}</td></tr>)}
        </tbody></table></div>
      </section>
      <section className="panel"><div className="panel-head"><div><h3>Rewind</h3><p className="muted">Preview and reverse all changes after a sequence number. Existing history is never erased.</p></div></div>
        <div className="toolbar"><input type="number" min="0" value={rewindSeq} onChange={e => setRewindSeq(e.target.value)} placeholder="Before sequence" /><button className="secondary" disabled={!rewindSeq} onClick={() => void startHistoryAction('rewind', rewindSeq)}>Preview rewind</button></div>
      </section>
    </div>;
    }
    if (page === 'Export Centre') return <div className="stack"><div className="panel">
      <div className="panel-head"><div><h3>Export centre</h3><p className="muted">Download school registers and confirmed duty lists.</p></div><ArrowDownToLine size={19} /></div>
      <div className="export-grid">
        {isWriter(me.role) && (['prefects', 'venues'] as const).map(table => <div className="export-card" key={table}><div className="export-icon"><FileSpreadsheet size={19} /></div><div><h4>{table === 'prefects' ? 'Prefects' : 'Duty venues'}</h4><p className="muted">Current register</p></div>
          <button className="secondary" onClick={() => void download(`/export/${table}`, `${table}.csv`)}>CSV</button><button className="secondary" onClick={() => void download(`/export/${table}.xlsx`, `${table}.xlsx`)}>Excel</button>
        </div>)}
        <div className="export-card"><div className="export-icon"><FileText size={19} /></div><div><h4>Duty allocation PDF</h4><p className="muted">Confirmed snapshots only</p></div>
          <select aria-label="Select confirmed duty list" onChange={e => setSelectedId(e.target.value)} value={selectedId}><option value="">Choose list</option>{allocations.filter(a => a.status === 'confirmed').map(a => <option key={a.id} value={a.id}>{allocationLabel(a)}</option>)}</select>
          <button className="secondary" disabled={!selectedId} onClick={() => void previewPdf(selectedId)}>Preview PDF</button>
          <button className="primary" disabled={!selectedId} onClick={() => void download(`/allocations/${selectedId}/export.pdf`, `duty-list-${selectedId}.pdf`)}>Download PDF</button>
        </div>
      </div>
    </div>
    {isWriter(me.role) && <section className="panel"><div className="panel-head"><div><h3>Import prefects or venues</h3><p className="muted">CSV or .xlsx, up to 1 MB and 1,000 rows. Preview and fix all errors before confirmation.</p></div><Upload size={19} /></div>
      <div className="import-grid">{(['prefects', 'venues'] as const).map(table => <label className="import-card" key={table}>
        <span className="export-icon"><FileSpreadsheet size={18} /></span><span><strong>{table === 'prefects' ? 'Prefects' : 'Duty venues'}</strong><small>Choose .csv or .xlsx</small></span>
        <input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={e => void previewImport(table, e.target.files?.[0])} />
      </label>)}</div>
      <div className="toolbar"><p className="muted">Prefect template includes the required headers. Section is optional; gender accepts Male/Female or M/F.</p>
        <button className="secondary" onClick={() => void download('/templates/prefects.xlsx', 'prefects-template.xlsx')}><ArrowDownToLine size={15} />Download prefect Excel template</button></div>
      {importPreview && <div className="import-preview">
        <div className={`notice ${importPreview.errors?.length ? 'notice-warn' : 'notice-ok'}`}>
          {importPreview.errors?.length ? `${importPreview.errors.length} issue(s) found; resolve them before importing.` : `${importPreview.rows?.length ?? 0} rows ready to import.`}
        </div>
        {!!importPreview.errors?.length && <div className="table-wrap"><table><thead><tr><th>Line</th><th>Error</th></tr></thead><tbody>{importPreview.errors.slice(0, 100).map((item: Row, i: number) => <tr key={i}><td>{item.line}</td><td>{item.error}</td></tr>)}</tbody></table></div>}
        {!!importPreview.rows?.length && <div className="import-row-list">{importPreview.rows.slice(0, 15).map((row: Row, i: number) => <div key={i}>{row.full_name ?? row.name} <span>{row.grade ? `Grade ${row.grade}` : ''}{row.gender ? ` · ${row.gender === 'M' ? 'Male' : 'Female'}` : ''}</span></div>)}</div>}
        <div className="toolbar import-actions"><button className="secondary" onClick={() => { setImportPreview(null); setImportPayload(null); }}>Cancel preview</button>
          <button className="primary" disabled={!importPayload || Boolean(importPreview.errors?.length) || !importPreview.rows?.length} onClick={() => void confirmImport()}>Confirm import</button></div>
      </div>}
    </section>}</div>;
    if (page === 'Administration') return <div className="stack">
      <section className="panel"><div className="panel-head"><div><h3>Accounts</h3><p className="muted">Only Super Admin can manage administrator accounts.</p></div><UserRoundCog size={19} /></div>
        <form className="user-create" onSubmit={saveUser}><label>Username<input name="username" minLength={3} maxLength={40} required /></label><label>Temporary password<input name="password" type="password" minLength={10} maxLength={128} required /></label>
          <label>Role<select name="role"><option value="admin">Admin</option><option value="duty_editor">Duty Editor</option><option value="visitor">Visitor</option></select></label><button className="primary"><Plus size={15} />Create account</button></form>
        <div className="table-wrap"><table><thead><tr><th>Username</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead><tbody>{users.map(user => <tr key={user.id}><td>{user.username}</td><td>{roleLabel[user.role as Role]}</td><td><span className={`pill ${user.active ? 'green' : 'gray'}`}>{user.active ? 'Active' : 'Disabled'}</span></td>
          <td className="row-actions"><button title="Reset password" onClick={() => void updateUser(user, {})}><KeyRound size={15} /></button><button title={user.active ? 'Disable account' : 'Enable account'} onClick={() => void updateUser(user, { active: !user.active })}>{user.active ? <X size={15} /> : <Check size={15} />}</button></td></tr>)}</tbody></table>
          {!users.length && <Empty title="No accounts yet" message="Create a staff account above." />}</div>
      </section>
    </div>;
    if (page === 'Settings') return <div className="settings-grid">
      {isWriter(me.role) &&
      <section className="panel"><div className="panel-head"><div><h3>School details</h3><p className="muted">Shown on exported duty lists.</p></div><SettingsIcon size={19} /></div>
        <form className="form-stack" onSubmit={saveSettings}><label>School name<input name="school_name" defaultValue={settings.school_name && settings.school_name.toLowerCase() !== 'school' ? settings.school_name : 'Sujatha Vidyalaya'} required maxLength={100} /></label>
          <label>Academic year<input name="academic_year" defaultValue={settings.academic_year ?? ''} required maxLength={100} /></label>
          <label>Current term<input name="term" defaultValue={settings.term ?? ''} required maxLength={100} /></label>
          <button className="primary">Save settings</button></form>
        <div className="logo-upload"><div><h4>School logo</h4><p className="muted">PNG or JPEG, up to 1 MB. Used on duty PDFs.</p></div><label className="secondary file-label"><Upload size={15} />Choose logo<input type="file" accept="image/png,image/jpeg" onChange={e => void uploadLogo(e.target.files?.[0])} /></label></div>
      </section>}
      <section className="panel"><div className="panel-head"><div><h3>Account security</h3><p className="muted">Changes require your current password.</p></div><KeyRound size={19} /></div>
        <form className="form-stack" onSubmit={saveUsername}><label>Username<input name="username" autoComplete="username" defaultValue={me.username} minLength={3} maxLength={40} pattern="[A-Za-z0-9_.-]{3,40}" required /></label><label>Current password<input name="current" type="password" autoComplete="current-password" required /></label><button className="secondary">Change username</button></form>
        <form className="form-stack" onSubmit={savePassword}><label>Current password<input name="current" type="password" autoComplete="current-password" required /></label><label>New password<input name="password" type="password" autoComplete="new-password" minLength={10} maxLength={128} required /></label><button className="secondary">Change password</button></form>
      </section>
    </div>;
    return <Empty title="Page unavailable" message="This module is not available for your role." />;
  };

  const sectionLeaderOptions = (field: string) => {
    const otherField = field === 'head_prefect_id' ? 'co_head_prefect_id' : 'head_prefect_id';
    const members = prefects.filter(prefect => prefect.active && !prefect.position && prefect.section_id === modal?.row?.id);
    const highestGrade = Math.max(0, ...members.map(prefect => prefect.grade));
    return members.filter(prefect => (prefect.grade === highestGrade || prefect.id === form[field])
      && (prefect.id === form[field] || prefect.id !== form[otherField]))
      .sort((a, b) => b.grade - a.grade || a.full_name.localeCompare(b.full_name));
  };
  const dataFields = modal?.table === 'prefects'
    ? [
      ['full_name', 'Full name', 'text'], ['section_id', 'Section (optional)', 'section'],
      ['grade', 'Grade', 'number'], ['gender', 'Gender (optional)', 'gender'],
      ['position', 'Head Board position', 'position'], ['active', 'Active', 'active']
    ]
    : modal?.table === 'venues'
      ? [['name', 'Venue name', 'text'], ['section_id', 'Section', 'section'], ['grade', 'Grade (optional)', 'optional-number'], ['min_prefects', 'Minimum prefects', 'number'], ['max_prefects', 'Capacity', 'number'], ['active', 'Active', 'active']]
  : [['name', 'Section name', 'text'], ['head_prefect_id', 'Section head', 'prefect'], ['co_head_prefect_id', 'Co-head', 'prefect']];

  return <div className="app-shell">
    <aside className={`sidebar ${drawer ? 'open' : ''}`}>
      <div className="sidebar-brand"><img className="school-logo" src="/logo.png" alt="Sujatha Vidyalaya school logo" /><div><strong>SV-PDMS</strong><small>Sujatha Vidyalaya</small></div><button className="icon-button mobile-close" onClick={() => setDrawer(false)}><X size={18} /></button></div>
      <nav aria-label="Main navigation">
        <p className="nav-caption">WORKSPACE</p>
        {allowedNav.slice(0, 9).map(item => <NavButton key={item.name} item={item} active={page === item.name} onClick={() => switchPage(item.name)} />)}
        <p className="nav-caption nav-caption-gap">MANAGE</p>
        {allowedNav.slice(9).map(item => <NavButton key={item.name} item={item} active={page === item.name} onClick={() => switchPage(item.name)} />)}
      </nav>
      <div className="sidebar-bottom"><div className="connection"><span className={`online-dot ${connected ? '' : 'offline'}`} />{connected ? 'Connected to school workspace' : 'Workspace connection unavailable'}</div>
        <button className="profile-button" onClick={() => switchPage('Settings')} title="Account and password settings"><span className="avatar">{me.username.slice(0, 1).toUpperCase()}</span><span><strong>{me.username}</strong><small>{roleLabel[me.role]}</small></span><ChevronDown size={15} /></button>
      </div>
    </aside>
    {drawer && <button className="backdrop" onClick={() => setDrawer(false)} aria-label="Close menu" />}
    <main className="main-area">
      <header className="topbar"><button className="icon-button menu-button" onClick={() => setDrawer(true)} aria-label="Open menu"><Menu size={20} /></button>
        <div className="breadcrumbs"><span>Workspace</span><ChevronRight size={14} /><strong>{pageTitle}</strong></div>
        <div className="top-actions"><span className="top-date"><CalendarDays size={15} />{new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
          <button className="icon-button" title={dark ? 'Switch to light mode' : 'Switch to dark mode'} onClick={() => setDark(!dark)}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button>
          <button className="icon-button" title="Sign out" onClick={() => void logout()}><LogOut size={18} /></button>
        </div>
      </header>
      <div className="page-content">
        <div className="page-heading"><div><p className="eyebrow">Sujatha Vidyalaya</p><h1>{pageTitle}</h1></div>
          {busy && <span className="sync-state"><span className="spinner small" />Syncing</span>}
        </div>
        {error && <div className="error-box" role="alert"><AlertTriangle size={17} /><span>{error}</span><button onClick={() => setError('')} aria-label="Dismiss error"><X size={15} /></button></div>}
        {content()}
      </div>
    </main>
    {modal && <div className="modal-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setModal(null); }}>
      <form className="modal-card" onSubmit={saveRecord}><div className="modal-head"><div><p className="eyebrow">{modal.row ? 'EDIT RECORD' : 'NEW RECORD'}</p><h3>{modal.row ? 'Update' : 'Add'} {modal.table === 'prefects' ? 'prefect' : modal.table === 'venues' ? 'venue' : 'section'}</h3></div><button type="button" className="icon-button" onClick={() => setModal(null)}><X size={18} /></button></div>
        <div className="form-stack">{dataFields.map(([key, label, type]) => <label key={key}>{label}
          {type === 'section' ? <select value={form[key] ?? ''} onChange={e => setForm({ ...form, [key]: e.target.value })}>
            {sections.length ? <option value="">No section</option> : <option value="" disabled>No sections yet — create one in Sections first</option>}
            {[...sections].sort((a, b) => a.name.localeCompare(b.name)).map(section => <option key={section.id} value={section.id}>{section.name}</option>)}</select>
            : type === 'prefect' ? <select value={form[key] ?? ''} onChange={e => setForm({ ...form, [key]: e.target.value })}>
              <option value="">None</option>{sectionLeaderOptions(key).map(prefect => <option key={prefect.id} value={prefect.id}>{prefect.full_name} · Grade {prefect.grade}</option>)}</select>
            : type === 'gender' ? <select value={form[key] ?? ''} onChange={e => setForm({ ...form, [key]: e.target.value })}><option value="">Not specified</option><option value="M">Male</option><option value="F">Female</option></select>
            : type === 'position' ? <select value={form[key]} onChange={e => setForm({ ...form, [key]: e.target.value })}><option value="">No position</option><option value="head">Head Prefect</option><option value="deputy_head">Deputy Head Prefect</option><option value="games_captain">Games Captain</option><option value="deputy_games_captain">Deputy Games Captain</option></select>
              : type === 'active' ? <select value={form[key]} onChange={e => setForm({ ...form, [key]: Number(e.target.value) })}><option value={1}>Active</option><option value={0}>Inactive</option></select>
                : <input type={type.includes('number') ? 'number' : 'text'} min={type.includes('number') ? 0 : undefined} max={key === 'grade' ? 13 : undefined} value={form[key] ?? ''} required={!['grade', 'section_id', 'position', 'head', 'co_head'].includes(key)} onChange={e => setForm({ ...form, [key]: type.includes('number') && e.target.value !== '' ? Number(e.target.value) : e.target.value })} />}
          {type === 'section' && modal.table === 'prefects' && <small className="muted">Choose a section to make this prefect eligible as its Head or Co-head.</small>}
          {type === 'section' && modal.table === 'venues' && <small className="muted">Choose a section to group this venue with its section in the duty list and PDF.</small>}
          {type === 'prefect' && <small className="muted">{modal.row?.id
            ? 'Only active prefects in this section at the highest grade are selectable. Grade 11 is allowed when it is the highest grade.'
            : 'Create the section and assign prefects to it first, then edit the section to choose leaders.'}</small>}
        </label>)}</div>
        <div className="modal-actions"><button type="button" className="secondary" onClick={() => setModal(null)}>Cancel</button><button className="primary"><Check size={15} />Save record</button></div>
      </form>
    </div>}
    {historyAction && historyPreview && <div className="modal-backdrop"><div className="modal-card history-confirm">
      <div className="modal-head"><div><p className="eyebrow">IMPACT PREVIEW</p><h3>Confirm {historyAction.kind}</h3></div><button className="icon-button" onClick={() => { setHistoryAction(null); setHistoryPreview(null); }}><X size={18} /></button></div>
      <p className="muted">{historyAction.kind === 'rewind' ? `${historyPreview.changes} change events will be reversed.` : `${historyPreview.changes.length} records will be changed.`} Existing history remains available.</p>
      {historyPreview.conflicts?.length > 0 && <div className="error-box">Some records no longer match their history state. Reload and resolve conflicts first.</div>}
      <div className="preview-change-list">{(historyPreview.changes ?? []).slice(0, 12).map((change: Row, i: number) => <div key={i}><strong>{change.table}</strong><span>{change.id}</span></div>)}</div>
      <div className="modal-actions"><button className="secondary" onClick={() => { setHistoryAction(null); setHistoryPreview(null); }}>Cancel</button>
        <button className="primary danger" disabled={Boolean(historyPreview.conflicts?.length)} onClick={() => void doHistoryAction()}>Confirm {historyAction.kind}</button></div>
    </div></div>}
    {toast && <div className="toast" role="status"><Check size={16} />{toast}</div>}
  </div>;
}

function NavButton({ item, active, onClick }: { item: { name: string; icon: any }; active: boolean; onClick: () => void }) {
  const Icon = item.icon;
  return <button className={`nav-item ${active ? 'active' : ''}`} onClick={onClick}><Icon size={17} /><span>{item.name}</span></button>;
}
function Stat({ label, value, icon: Icon, detail }: { label: string; value: number; icon: any; detail: string }) {
  return <div className="stat-card"><div className="stat-top"><span>{label}</span><span className="stat-icon"><Icon size={17} /></span></div><strong>{value}</strong><small>{detail}</small></div>;
}
function SearchInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <div className="search-box"><Search size={16} /><input placeholder="Search…" value={value} onChange={e => onChange(e.target.value)} /></div>;
}
function Empty({ title, message }: { title: string; message: string }) {
  return <div className="empty-state"><div><CircleHelp size={20} /></div><strong>{title}</strong><p>{message}</p></div>;
}
function AllocationList({ rows, selected, onSelect, emptyMessage }: {
  rows: Allocation[]; selected?: string; onSelect: (id: string) => void; emptyMessage?: string
}) {
  if (!rows.length) return <Empty title="No duty lists" message={emptyMessage ?? 'Draft and confirmed lists will appear here.'} />;
  return <div className="allocation-list">{rows.map(row => <button className={`allocation-row ${selected === row.id ? 'chosen' : ''}`} key={row.id} onClick={() => onSelect(row.id)} aria-label={`Open ${allocationLabel(row)} ${row.status} duty list`}>
    <span className="allocation-icon"><ClipboardList size={17} /></span><span className="allocation-main"><strong>{allocationLabel(row)}</strong><small>{row.academic_year} · Term {row.term} · Version {row.version}</small></span><span className={`pill ${row.status === 'confirmed' ? 'green' : row.status === 'draft' ? 'amber' : 'gray'}`}>{row.status}</span><span className="allocation-open">Open</span><ChevronRight size={16} />
  </button>)}</div>;
}
function PreviewRows({ rows, prefects, venues }: { rows: Assignment[]; prefects: Prefect[]; venues: Venue[] }) {
  return <div className="preview-rows">{rows.map((row, i) => <div key={`${row.venueId}-${row.prefectId}-${i}`}>
    <span>{venues.find(v => v.id === row.venueId)?.name ?? row.venueId}</span><ChevronRight size={14} /><strong>{prefects.find(p => p.id === row.prefectId)?.full_name ?? row.prefectId}</strong>
  </div>)}</div>;
}

export default App;
