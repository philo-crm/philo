import { useState } from 'react'
import { HONEYPOT_FIELD, type FunnelForm } from './api.ts'

/** A form a website can paste in as-is, posting straight to this funnel. */
export function sampleForm(intakeUrl: string): string {
  return `<form method="post" action="${intakeUrl}">
  <input name="name" placeholder="Your name">
  <input name="email" type="email" placeholder="Email">
  <input name="phone" type="tel" placeholder="Phone">
  <!-- Any other field is kept with the lead, under its own name. -->
  <textarea name="message"></textarea>
  <!-- Spam trap: hidden from people, filled in by bots. Leave it empty. -->
  <input name="${HONEYPOT_FIELD}" tabindex="-1" autocomplete="off" style="display:none">
  <button type="submit">Send</button>
</form>`
}

/** The intake path every form key sits under: what the script looks for in a form's action. */
function intakePrefix(intakeUrl: string): string {
  const at = intakeUrl.lastIndexOf('/api/intake/')
  return at === -1 ? intakeUrl : intakeUrl.slice(0, at + '/api/intake/'.length)
}

/**
 * The attribution snippet — ADR-0018. Pasted on the operator's own pages, never
 * served by Philo. It remembers the first page of the visit that carried UTM
 * tags, a click id or another site as referrer, in sessionStorage only, and
 * fills hidden inputs on any form posting to this Philo. Written as plain ES5
 * so it runs on whatever page it lands on, and kept short enough to read.
 */
export function attributionScript(intakeUrl: string): string {
  return `<script>
/* Philo: remembers where this visit came from (UTM tags, ad click ids, the
   referring site's name) and adds it to forms that post to Philo. No cookies;
   kept only in this tab, and sent only with the visitor's own form. */
(function () {
  var INTAKE = ${JSON.stringify(intakePrefix(intakeUrl))};
  var KEY = 'philo_attribution';
  var PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
    'fbclid', 'gclid', 'gbraid', 'wbraid', 'ttclid', 'li_fat_id'];
  var store, saved = null;
  try { store = window.sessionStorage; store.getItem(KEY); } catch (e) { return; }
  try { saved = JSON.parse(store.getItem(KEY)); } catch (e) {}
  if (!saved) {
    var query = new URLSearchParams(location.search), found = {}, any = false, host = '';
    PARAMS.forEach(function (name) {
      var value = query.get(name);
      if (value) { found[name] = value.slice(0, 500); any = true; }
    });
    try { host = new URL(document.referrer).hostname; } catch (e) {}
    if (host && host !== location.hostname) { found._referrer = host; any = true; }
    if (any) {
      found._landing_page = location.pathname;
      saved = found;
      try { store.setItem(KEY, JSON.stringify(saved)); } catch (e) {}
    }
  }
  if (!saved) return;
  function fill(form) {
    var action = '';
    try { action = new URL(form.getAttribute('action') || '', location.href).href; } catch (e) {}
    if (action.indexOf(INTAKE) !== 0) return;
    Object.keys(saved).forEach(function (name) {
      var input = form.querySelector('input[name="' + name + '"]');
      if (!input) {
        input = document.createElement('input');
        input.type = 'hidden';
        input.name = name;
        form.appendChild(input);
      }
      if (!input.value) input.value = saved[name];
    });
  }
  function fillAll() { Array.prototype.forEach.call(document.forms, fill); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fillAll);
  else fillAll();
  document.addEventListener('submit', function (event) { fill(event.target); }, true);
})();
</script>`
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)

  function copy() {
    // Absent on http origins other than localhost, which is a deployment
    // DESIGN.md allows — so the text stays selectable beside the button.
    void navigator.clipboard?.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false),
    )
  }

  return (
    <button type="button" aria-label={label} onClick={copy}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

/**
 * Everything a website needs to send leads into one funnel: its form's URL,
 * what to post there, and a form to start from. The URL alone says which
 * funnel — each funnel has a form key of its own (ADR-0009).
 */
export function IntakeDetails({ form }: { form: FunnelForm }) {
  const sample = sampleForm(form.intakeUrl)
  const script = attributionScript(form.intakeUrl)
  return (
    <div className="intake">
      <div className="field">
        <span className="field-label">Intake URL</span>
        <div className="copy-row">
          <code className="intake-url">{form.intakeUrl}</code>
          <CopyButton text={form.intakeUrl} label={`Copy the ${form.name} intake URL`} />
        </div>
      </div>
      <p className="hint">
        Point a website form at this URL with <code>POST</code>, as a plain HTML form or as JSON. Philo
        reads <code>name</code> (or <code>first_name</code> and <code>last_name</code>),{' '}
        <code>email</code> and <code>phone</code>, needs at least one of the last two, and keeps every
        other field with the lead. A filled-in <code>{HONEYPOT_FIELD}</code> field marks it as spam.
      </p>
      <details>
        <summary>Sample form</summary>
        <pre className="intake-sample">{sample}</pre>
        <CopyButton text={sample} label={`Copy the ${form.name} sample form`} />
      </details>
      <details>
        <summary>Where leads come from</summary>
        <p className="hint">
          Paste this script on every page of your website, before the closing <code>{'</body>'}</code>, to
          record each lead&apos;s campaign (UTM tags), ad click id and the name of the site that sent them.
          It sets no cookies, keeps what it found only in the visitor&apos;s open tab, and sends it only
          with their form. Whether it needs the visitor&apos;s consent first depends on the law where you
          operate, as with any ad tag.
        </p>
        <pre className="intake-sample">{script}</pre>
        <CopyButton text={script} label={`Copy the ${form.name} attribution script`} />
      </details>
    </div>
  )
}
