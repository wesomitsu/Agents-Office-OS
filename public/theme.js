// Applies the saved theme before the page paints, so it doesn't flash.
try { const t = localStorage.getItem('theme'); if (t) document.documentElement.dataset.theme = t; } catch {}
