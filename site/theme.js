// 外觀：隨系統、淺色、深色。在 <head> 先執行，畫面才不會先閃一下另一種顏色。
(() => {
  const KEY = 'khah-ho-khang.theme';
  const BAR = { light: '#26336f', dark: '#1d2650' }; // 手機瀏覽器上方的顏色，和 style.css 的 --ink 相同
  const NAMES = { system: '隨系統', light: '淺色', dark: '深色' };
  const ICONS = {
    system: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/>',
    light: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
    dark: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
  };
  const icon = (key) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[key]}</svg>`;
  const systemDark = matchMedia('(prefers-color-scheme: dark)');
  let choice = read();

  function read() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY));
      return Object.hasOwn(NAMES, saved) ? saved : 'system';
    } catch {
      return 'system';
    }
  }

  function apply() {
    const theme = choice === 'system' ? (systemDark.matches ? 'dark' : 'light') : choice;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = BAR[theme];
    const button = document.getElementById('theme');
    if (!button) return;
    button.innerHTML = icon(choice);
    button.title = `外觀：${NAMES[choice]}`;
    button.setAttribute('aria-label', button.title);
    for (const option of document.querySelectorAll('#theme-menu button')) {
      option.setAttribute('aria-pressed', option.value === choice);
    }
  }

  function setup() {
    const button = document.getElementById('theme');
    const menu = document.getElementById('theme-menu');
    const toggle = (open) => {
      menu.hidden = !open;
      button.setAttribute('aria-expanded', open);
    };
    menu.innerHTML = Object.keys(NAMES)
      .map((key) => `<button type="button" value="${key}">${icon(key)}${NAMES[key]}</button>`).join('');
    menu.addEventListener('click', (e) => {
      const option = e.target.closest('button');
      if (!option) return;
      choice = option.value;
      try {
        localStorage.setItem(KEY, JSON.stringify(choice));
      } catch { /* 不能儲存時，這次瀏覽仍然有效 */ }
      apply();
      toggle(false);
      button.focus();
    });
    button.addEventListener('click', () => toggle(menu.hidden));
    // 點選單以外的地方、按 Esc 或用 Tab 離開時關閉。
    const box = button.parentElement;
    document.addEventListener('pointerdown', (e) => { if (!box.contains(e.target)) toggle(false); });
    box.addEventListener('focusout', (e) => { if (e.relatedTarget && !box.contains(e.relatedTarget)) toggle(false); });
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || menu.hidden) return;
      toggle(false);
      button.focus();
    });
    apply();
    box.hidden = false;
  }

  apply();
  systemDark.addEventListener('change', apply);
  addEventListener('storage', (e) => {
    if (e.key !== KEY && e.key !== null) return;
    choice = read();
    apply();
  });
  document.addEventListener('DOMContentLoaded', setup);
})();
