import { PDFDocument, rgb, StandardFonts, type PDFFont } from 'pdf-lib';
import { reply } from './data.ts';
import { formatPosition } from '../shared/position.ts';

const isAllowed = (role: string) => ['super_admin', 'admin', 'duty_editor'].includes(role);
const keyOf = (entry: any) => `${entry.section || ''}\u0000${entry.venue}`;
const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();

async function staticLogo(assets: any) {
  if (!assets) throw new Error('Static asset binding is unavailable');
  const response = await assets.fetch(new Request('https://assets/logo.png'));
  if (!response.ok) throw new Error('School logo asset could not be loaded');
  return { bytes: new Uint8Array(await response.arrayBuffer()), mime: 'image/png' };
}

async function drawReport(snapshot: any, logoData?: { bytes: Uint8Array; mime: string }) {
  const pdf = await PDFDocument.create();
  const font: PDFFont = await pdf.embedFont(StandardFonts.Helvetica);
  const pageSize: [number, number] = [595.28, 841.89];
  const margin = 42;
  const width = pageSize[0] - margin * 2;
  const ink = rgb(0.13, 0.18, 0.25);
  const muted = rgb(0.38, 0.43, 0.5);
  const accent = rgb(0.1, 0.36, 0.34);
  const configuredSchool = clean(snapshot.settings?.find((x: any) => x.key === 'school_name')?.value);
  const schoolName = configuredSchool && configuredSchool.toLowerCase() !== 'school' ? configuredSchool : 'Sujatha Vidyalaya';
  const title = 'PREFECT DUTY ALLOCATION LIST';
  const date = new Date().toISOString().slice(0, 10);
  const english = (value: unknown) => clean(value).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]+/g, ' [English text required] ').replace(/\s+/g, ' ').trim();
  let page: any;
  let y = 0;
  let logo: any;
  if (logoData) logo = logoData.mime === 'image/png' ? await pdf.embedPng(logoData.bytes) : await pdf.embedJpg(logoData.bytes);

  const fitText = (text: string, maxWidth: number, size: number) => {
    if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
    let result = '';
    for (const char of [...text]) {
      if (font.widthOfTextAtSize(result + char + '...', size) > maxWidth) break;
      result += char;
    }
    return result + '...';
  };
  const text = (value: unknown, x: number, baseline: number, maxWidth: number, size = 10, color = ink) => {
    const valueText = fitText(english(value), maxWidth, size);
    if (valueText) page.drawText(valueText, { x, y: baseline, size, font, color });
  };
  const newPage = () => {
    page = pdf.addPage(pageSize);
    y = pageSize[1] - margin;
    if (logo) {
      const scale = Math.min(42 / logo.width, 42 / logo.height, 1);
      page.drawImage(logo, { x: pageSize[0] - margin - logo.width * scale, y: y - 4 - logo.height * scale,
        width: logo.width * scale, height: logo.height * scale });
    }
    text(schoolName, margin, y - 18, width - (logo ? 58 : 0), 13, accent);
    y -= 42;
    if (page === pdf.getPages()[0]) {
      text(title, margin, y, width, 15, ink);
      y -= 21;
      text(`Academic year: ${clean(snapshot.academic_year)}    Term: ${clean(snapshot.term)}    Date: ${date}`,
        margin, y, width, 9, muted);
      y -= 20;
    } else {
      text(title, margin, y, width, 10, muted);
      y -= 17;
    }
    page.drawLine({ start: { x: margin, y }, end: { x: pageSize[0] - margin, y }, thickness: 0.7, color: accent });
    y -= 17;
  };
  const ensure = (height: number) => {
    if (y - height < margin + 80) newPage();
  };
  const sectionHeader = (label: string) => {
    ensure(25);
    page.drawRectangle({ x: margin, y: y - 7, width, height: 20, color: rgb(0.93, 0.96, 0.95) });
    text(label, margin + 7, y, width - 14, 10, accent);
    y -= 25;
  };
  const row = (left: string, right: string, label: string) => {
    ensure(22);
    text(left, margin + 7, y, width * 0.62, 9);
    text(right, margin + width * 0.65, y, width * 0.32 - 7, 9, muted);
    page.drawLine({ start: { x: margin, y: y - 5 }, end: { x: pageSize[0] - margin, y: y - 5 },
      thickness: 0.3, color: rgb(0.88, 0.9, 0.92) });
    y -= 20;
  };
  newPage();
  sectionHeader('HEAD BOARD');
  for (const member of snapshot.head_board ?? [])
    row(`${clean(member.name)} (G${clean(member.grade)}${member.gender ? `,${member.gender}` : ''})`,
      formatPosition(member.position), 'head');

  const grouped = new Map<string, any[]>();
  for (const duty of snapshot.duties ?? []) {
    const key = keyOf(duty);
    grouped.set(key, [...(grouped.get(key) ?? []), duty]);
  }
  const groups = [...grouped.entries()].sort(([a], [b]) => {
    const aIndependent = !a.split('\u0000', 1)[0];
    const bIndependent = !b.split('\u0000', 1)[0];
    return Number(aIndependent) - Number(bIndependent) || a.localeCompare(b);
  });
  let lastSection: string | null = null;
  for (const [, duties] of groups) {
    const first = duties[0];
    const section = clean(first.section) || 'Independent venues';
    const venue = clean(first.venue);
    if (section !== lastSection) {
      if (lastSection !== null) {
        ensure(90);
        y -= 8;
        page.drawLine({ start: { x: margin, y }, end: { x: pageSize[0] - margin, y }, thickness: 0.6, color: muted });
        y -= 12;
      } else {
        ensure(64);
      }
      sectionHeader(section);
      lastSection = section;
    }
    ensure(39);
    text(venue, margin + 7, y, width - 14, 9, accent);
    y -= 17;
    const orderedDuties = [...duties].sort((a, b) =>
      Number(b.grade) - Number(a.grade) || clean(a.name).localeCompare(clean(b.name)));
    for (const [index, duty] of orderedDuties.entries())
      row(`${index + 1}. ${clean(duty.name)} (G${clean(duty.grade)}${duty.gender ? `,${duty.gender}` : ''})`, '', 'duty');
  }

  if (y - 66 < margin) newPage();
  y -= 22;
  const signatureY = Math.max(margin + 28, y - 18);
  for (const [x, label] of [[margin, 'Member of the Head Board'], [pageSize[0] / 2 + 12, 'Prefect Board Member']] as const) {
    page.drawLine({ start: { x, y: signatureY }, end: { x: x + width / 2 - 20, y: signatureY }, thickness: 0.7, color: muted });
    text(label, x, signatureY - 15, width / 2 - 20, 8, muted);
    text('Date: __________________', x, signatureY - 30, width / 2 - 20, 8, muted);
  }
  return pdf.save();
}

export async function exportDutyPdf(id: string, me: any, env: any) {
  if (!isAllowed(me.role)) return reply({ error: 'Forbidden' }, 403);
  const snapshot = await env.DB.prepare(
    'SELECT data_json FROM allocation_snapshots WHERE allocation_id=? ORDER BY allocation_version DESC,created_at DESC LIMIT 1'
  ).bind(id).first();
  if (!snapshot) return reply({ error: 'Confirm this duty list before exporting its PDF' }, 409);
  try {
    const logoRecord = await env.DB.prepare("SELECT r2_key,mime FROM assets WHERE id='school_logo'").first();
    const logoObject = logoRecord && env.R2 ? await env.R2.get(logoRecord.r2_key) : null;
    if (logoRecord && !logoObject) throw new Error('Stored school logo is missing');
    const logoData = logoObject
      ? { bytes: new Uint8Array(await logoObject.arrayBuffer()), mime: logoRecord.mime }
      : await staticLogo(env.ASSETS);
    const output = await drawReport(JSON.parse(snapshot.data_json), logoData);
    const pdfBytes = new ArrayBuffer(output.byteLength);
    new Uint8Array(pdfBytes).set(output);
    return new Response(pdfBytes, { headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="duty-list-${id}.pdf"`,
      'cache-control': 'no-store'
    } });
  } catch (error) {
    console.error(error);
    return reply({ error: 'Duty PDF could not be generated' }, 500);
  }
}

export async function uploadLogo(req: Request, body: any, me: any, env: any) {
  if (!['super_admin', 'admin'].includes(me.role)) return reply({ error: 'Forbidden' }, 403);
  if (!env.R2) return reply({ error: 'R2 storage is not configured' }, 503);
  if (typeof body.image !== 'string' || body.image.length > 1_500_000)
    return reply({ error: 'Send a PNG or JPEG under 1 MB' }, 400);
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(body.image);
  if (!match) return reply({ error: 'Send a PNG or JPEG data URL' }, 400);
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(match[2]), char => char.charCodeAt(0)); }
  catch { return reply({ error: 'Invalid image encoding' }, 400); }
  const png = match[1] === 'image/png';
  const valid = png
    ? bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)
    : bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!valid || bytes.length > 1_000_000) return reply({ error: 'Invalid image or image exceeds 1 MB' }, 400);
  const id = 'school_logo', requestedKey = `school-logo/${crypto.randomUUID()}`, mime = match[1];
  const before = await env.DB.prepare("SELECT id,r2_key,mime FROM assets WHERE id=?").bind(id).first();
  let r2Key = requestedKey;
  try {
    const stored = await env.R2.put(requestedKey, bytes, { httpMetadata: { contentType: mime } });
    if (typeof stored?.url === 'string') r2Key = stored.url;
    const batch = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO assets (id,r2_key,mime) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET r2_key=excluded.r2_key,mime=excluded.mime').bind(id, r2Key, mime),
      env.DB.prepare(`INSERT INTO change_events
        (batch_id,user_id,category,table_name,record_id,before_json,after_json)
        VALUES (?,?,'settings','assets',?,?,?)`).bind(batch, me.id, id, before ? JSON.stringify(before) : null, JSON.stringify({ id, r2_key: r2Key, mime }))
    ]);
  } catch (error) {
    await env.R2.delete(r2Key);
    throw error;
  }
  return reply({ ok: true }, 200);
}
