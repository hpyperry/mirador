// Shared helpers for reading and posting the standalone settings page.
import { fetchText } from './harness.mjs';

export const settingsField = (html, name) => (new RegExp(`name="${name}"[^>]*value="([^"]*)"`).exec(html) || [])[1] ?? '';
export const settingsText = (html, id) => (new RegExp(`id="${id}"[^>]*>([^<]*)<`).exec(html) || [])[1] || '';
export const settingsCsrf = (html) => (/name="csrf" value="([^"]+)"/.exec(html) || [])[1] || '';
export const settingsChecked = (html, name) => new RegExp(`name="${name}"[^>]*\\bchecked\\b`).test(html);
export const settingsSelected = (html, name) => (new RegExp(`<select name="${name}"[^>]*>[\\s\\S]*?<option value="([^"]*)" selected>`).exec(html) || [])[1] || '';

export const settingsFormValues = (html, overrides = {}) => ({
  csrf: settingsCsrf(html), settings_revision: settingsField(html, 'settings_revision'), host: '127.0.0.1', security_level: settingsSelected(html, 'security_level') || '0',
  ...(settingsChecked(html, 'trusted') ? { trusted: 'on' } : {}),
  ...Object.fromEntries([
    'port', 'port_tries', 'html_port', 'settings_port', 'root', 'max_preview', 'export_max_bytes', 'export_max_pages', 'export_max_depth', 'archive_max_depth',
    'archive_max_bytes', 'archive_max_extracted_bytes', 'archive_max_entries', 'archive_max_entry_bytes', 'archive_cache_bytes',
    'search_scan_files', 'search_scan_time_ms', 'search_max_groups', 'search_max_hits', 'search_hits_per_file',
    'folder_zip_max_bytes', 'format_max_upload_bytes', 'format_max_output_bytes', 'format_max_concurrency',
  ].map((name) => [name, settingsField(html, name)])),
  ...overrides,
});

export const postSettings = (srv, cookie, values) => {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) if (value !== undefined) form.append(key, value);
  return fetch(`${srv.settingsUrl}/settings?__mirador=settings`, { method: 'POST', headers: { cookie }, body: form, redirect: 'manual' });
};

export const readSettingsPage = async (srv, cookie) => (await fetchText(`${srv.settingsUrl}/settings?__mirador=settings`, { headers: { cookie } })).text;

export const trustRootSections = (text) => {
  const out = {};
  let current = '';
  for (const line of text.split(/\r?\n/)) {
    const match = /^\[roots\."(.+)"\]\s*$/.exec(line.trim());
    if (match) { current = match[1]; out[current] = ''; continue; }
    if (current && line.trim()) out[current] += `${line.trim()}\n`;
  }
  return out;
};
