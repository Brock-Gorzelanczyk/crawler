/* The Crawler app is live, with its own landing page (2026-11-30). This page now sends every visitor there, keeping
   the bio link's ?src= tag, so nobody buys through the old Payment Links without an app account. Terms and Privacy
   stay here. index.html also has a meta refresh for visitors without JavaScript. */
(function () {
  var src = /^[a-z0-9_-]{1,20}$/i.test(new URLSearchParams(location.search).get("src") || "")
    ? "?src=" + new URLSearchParams(location.search).get("src") : "";
  location.replace("https://crawlerapp.up.railway.app/" + src);
})();
