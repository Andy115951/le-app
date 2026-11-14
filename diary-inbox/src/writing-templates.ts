import type { DraftStorage } from './working-drafts.ts';

export type WritingTemplate = { id: string; title: string; body: string };
export const MAX_TEMPLATES = 12;
export const MAX_TEMPLATE_TITLE = 32;
export const MAX_TEMPLATE_BODY = 3000;
const key = 'diary-writing-templates';
type TemplateStorage = Pick<DraftStorage, 'get' | 'set'>;

function validTemplate(value: unknown): value is WritingTemplate {
  const template = value as WritingTemplate | null;
  return !!template && typeof template.id === 'string' && /^[0-9a-f]{32}$/.test(template.id) &&
    typeof template.title === 'string' && template.title.trim().length > 0 && template.title.length <= MAX_TEMPLATE_TITLE &&
    typeof template.body === 'string' && template.body.trim().length > 0 && template.body.length <= MAX_TEMPLATE_BODY;
}

export function loadWritingTemplates(storage: TemplateStorage): WritingTemplate[] {
  const stored = storage.get(key);
  if (stored === null) return [];
  let templates: unknown;
  try { templates = JSON.parse(stored); } catch { throw new Error('无法读取本机写作模板'); }
  if (!Array.isArray(templates) || templates.length > MAX_TEMPLATES || !templates.every(validTemplate) ||
    new Set(templates.map(template => template.id)).size !== templates.length) throw new Error('无法读取本机写作模板');
  return templates;
}

export function changeWritingTemplate(storage: TemplateStorage, previous: WritingTemplate | undefined, next: WritingTemplate | null) {
  const templates = loadWritingTemplates(storage);
  const index = templates.findIndex(template => template.id === (previous?.id ?? next?.id));
  const existing = templates[index];
  if (previous ? !existing || existing.title !== previous.title || existing.body !== previous.body : !!existing) {
    throw new Error('模板已在其他窗口更新，请重新打开写作模板');
  }
  if (next && (!validTemplate(next) || (previous && next.id !== previous.id))) throw new Error('请填写模板标题和内容');
  if (next && !previous && templates.length >= MAX_TEMPLATES) throw new Error(`最多可保存 ${MAX_TEMPLATES} 个模板`);
  if (previous) templates.splice(index, 1, ...(next ? [next] : []));
  else if (next) templates.push(next);
  storage.set(key, JSON.stringify(templates));
  return templates;
}
