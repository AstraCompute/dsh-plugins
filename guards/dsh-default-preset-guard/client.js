/**
 * dsh-default-preset-guard — Client half.
 *
 * While the default Agent preset is unusable, shows a compact warning chip in the
 * composer's leading toolbar (conversation.input.left), which renders in both the
 * Hero and the composer layout of a Session: which preset failed and which one new
 * sessions use instead, with the full diagnostic in the chip's tooltip. The state
 * comes from the Host half's same-origin status route, so the two halves cannot
 * disagree. Nothing renders when the default is healthy.
 */
window.__ModuleLoader__.load({
  id: 'dsh-default-preset-guard',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useState } = React;

    const NS = 'defaultPresetGuard';
    const STATUS_PATH = '/dsh-default-preset-guard';
    const REFRESH_MS = 15000;
    const SLOT = 'conversation.input.left';

    const zh = {
      'chip.text': '默认预设「{name}」不可用，已改用「{fallback}」',
      'chip.text.noFallback': '默认预设「{name}」不可用，且没有其他可用预设',
      'chip.reason': '原因：{reason}',
      'chip.hint': '修复或更新提供该预设的插件后会自动恢复；期间可在模式选择器里手动切换到其他可用模式。',
      'chip.dismiss': '不再提示',
      'preset.standard': '标准模式',
      'preset.chat': '聊天模式',
      'preset.minimal': '极简模式',
      'preset.cordis': '创造模式',
      'preset.ptc': 'PTC 模式',
    };
    const en = {
      'chip.text': 'Default preset “{name}” unavailable; using “{fallback}”',
      'chip.text.noFallback': 'Default preset “{name}” unavailable; no other preset is usable',
      'chip.reason': 'Reason: {reason}',
      'chip.hint': 'It recovers automatically once the plugin providing the preset is fixed or updated; meanwhile pick another mode in the preset selector.',
      'chip.dismiss': 'Dismiss',
      'preset.standard': 'Standard',
      'preset.chat': 'Chat',
      'preset.minimal': 'Minimal',
      'preset.cordis': 'Creator',
      'preset.ptc': 'PTC',
    };

    const BUILT_IN = new Set(['standard', 'chat', 'minimal', 'cordis', 'ptc']);
    /** Roster name first (custom presets), then the built-in display name the picker uses, then the id. */
    function presetName(id, rosterName, t) {
      if (rosterName) return rosterName;
      return id && BUILT_IN.has(id) ? t('preset.' + id) : (id ?? '');
    }

    // Host toast tokens (see dsh-client-ui-primitives Toast.module.css); a renamed token
    // only changes appearance, never rendering.
    const chip = {
      display: 'inline-flex', alignItems: 'center', gap: '6px', maxWidth: 'min(520px, 60vw)', boxSizing: 'border-box',
      margin: '0 4px', padding: '0 8px', height: '24px', borderRadius: '12px', flexShrink: 0,
      background: 'var(--dsw-alias-toast-bg, rgba(128,128,128,0.12))',
      color: 'var(--dsw-alias-toast-label, inherit)',
      border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.25))',
      fontSize: '12px', lineHeight: '18px', whiteSpace: 'nowrap',
    };
    const icon = { flexShrink: 0, width: '14px', height: '14px', color: 'var(--dsw-alias-state-warn-label, #b45309)' };
    const text = { overflow: 'hidden', textOverflow: 'ellipsis' };
    const dismiss = {
      flexShrink: 0, border: 'none', background: 'none', padding: '0 0 0 4px', margin: 0,
      color: 'var(--dsw-alias-toast-action, inherit)', fontSize: '12px', lineHeight: '18px',
      cursor: 'pointer', font: 'inherit', opacity: 0.8,
    };

    function WarnIcon() {
      return h('svg', { viewBox: '0 0 16 16', style: icon, 'aria-hidden': 'true', fill: 'currentColor' },
        h('path', { d: 'M8 1.5 15 14H1L8 1.5zm0 3.2L3.6 12.6h8.8L8 4.7z' }),
        h('rect', { x: '7.3', y: '6.6', width: '1.4', height: '3.2', rx: '0.7' }),
        h('circle', { cx: '8', cy: '11.2', r: '0.8' }));
    }

    function GuardNotice({ t }) {
      const [status, setStatus] = useState(null);
      const [dismissed, setDismissed] = useState(false);
      useEffect(() => {
        let live = true;
        let inflight = false;
        const run = async () => {
          if (inflight) return;
          inflight = true;
          try {
            const response = await fetch(STATUS_PATH, { cache: 'no-store', credentials: 'same-origin' });
            if (!response.ok) return;
            const data = await response.json();
            if (live && data && data.ok) setStatus(data);
          } catch {
            // Host half absent or a transient network error: stay silent rather than guess.
          } finally {
            inflight = false;
          }
        };
        void run();
        const timer = setInterval(() => void run(), REFRESH_MS);
        return () => { live = false; clearInterval(timer); };
      }, []);
      if (dismissed || !status || !status.active) return null;
      const name = presetName(status.userDefault, status.userDefaultName, t);
      const fallback = presetName(status.fallback, status.fallbackName, t);
      const lines = [
        status.fallback ? t('chip.text', { name, fallback }) : t('chip.text.noFallback', { name }),
        status.reason ? t('chip.reason', { reason: status.reason }) : null,
        t('chip.hint'),
      ].filter(Boolean);
      return h('span', { role: 'status', style: chip, title: lines.join('\n') },
        h(WarnIcon),
        h('span', { style: text }, lines[0]),
        h('button', { type: 'button', style: dismiss, 'aria-label': t('chip.dismiss'), title: t('chip.dismiss'), onClick: () => setDismissed(true) }, '×'));
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'default-preset-guard: dictionaries');
        // The leading toolbar renders in both the Hero and the composer layout of a Session.
        ctx.slots.inject(SLOT, () => ctx.slots.register({
          name: SLOT, id: 'default-preset-guard', order: 3,
        }, function DefaultPresetGuardNotice() {
          const t = ctx.locale.bind(NS);
          return h(GuardNotice, { t });
        }));
      },
    };
  },
});
