// FreeMilk agrega <freemilk-badge> al HTML publicado (con shadow DOM cerrado y
// estilos !important). La app lo quita para que no tape la barra de navegación.
// Se instala antes de que se parsee el body y observa inserciones posteriores.
(function () {
  window.__freemilkBadgeCleaner = true;

  function removeBadges() {
    var badges = document.querySelectorAll('freemilk-badge');
    for (var i = 0; i < badges.length; i += 1) {
      badges[i].remove();
    }
    return badges.length > 0;
  }

  var observer = new MutationObserver(function () {
    removeBadges();
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function watchBody() {
    removeBadges();
    observer.disconnect();
    if (document.body) {
      // Por si el navegador de FreeMilk la vuelve a insertar después de cargar.
      observer.observe(document.body, { childList: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', watchBody, { once: true });
  } else {
    watchBody();
  }

  window.addEventListener('load', removeBadges, { once: true });
})();
