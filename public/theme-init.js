// Runs before the page paints so the saved theme shows with no flash. Light, dark, or follow the device.
(function () {
  try { var t = localStorage.getItem('nexus.theme'); if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t); } catch (e) {}
})();
