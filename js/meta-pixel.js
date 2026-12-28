/* Meta pixel for retargeting. Counts page visits only.
 *
 * Never sent: test answers, recordings, results, names, emails, or button and form
 * contents. Automatic events are off, so Meta gets the page visit and nothing else.
 *
 * Off until both are true:
 *   1. PIXEL_ID is filled in.
 *   2. The visitor said yes (localStorage "ts_ads_ok" = "1", set by the consent prompt).
 * A browser that sends Global Privacy Control counts as a no.
 */
(function () {
  var PIXEL_ID = '';
  var HOSTS = ['topspeech.health', 'www.topspeech.health'];
  // Pages about one person: a result, a sign-in, a shared report or an account.
  var NEVER = /(result|report|verify|retake|account|handoff|parent)/i;
  // A link can carry a token or an email; Meta records the full address, so skip those.
  var PRIVATE = /[?&#](token|t|code|email|e|uid|id|session|report|result|score|oobcode|apikey)=/i;

  function allowed() {
    if (!/^\d{10,20}$/.test(PIXEL_ID)) return false;
    if (HOSTS.indexOf(location.hostname) < 0) return false;
    if (navigator.globalPrivacyControl) return false;
    if (NEVER.test(location.pathname) || PRIVATE.test(location.search + location.hash)) return false;
    try { return localStorage.getItem('ts_ads_ok') === '1'; } catch (e) { return false; }
  }

  function load() {
    if (window.fbq || !allowed()) return false;
    !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
    n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
    n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
    t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
    document,'script','https://connect.facebook.net/en_US/fbevents.js');
    fbq('set', 'autoConfig', false, PIXEL_ID);
    fbq('init', PIXEL_ID);
    fbq('track', 'PageView');
    return true;
  }

  window.tsMetaPixel = {
    load: load,
    answer: function (yes) {
      try { localStorage.setItem('ts_ads_ok', yes ? '1' : '0'); } catch (e) {}
      if (yes) load();
    }
  };
  load();
})();
