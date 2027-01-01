/* The Crawler app is live, with its own landing page (2026-11-30) and its own Terms and privacy page. Every page here sends
   visitors there, so nobody reads old terms or buys through the old Payment Links without an app account. The front page
   keeps the bio link's ?src= tag; terms.html and privacy.html keep the #section. Each page also has a meta refresh for
   visitors without JavaScript. */
(function () {
  var page = /\/(terms|privacy)(?:\.html)?$/.exec(location.pathname);
  if (page) return location.replace("https://crawlerapp.dev/" + page[1] + location.hash);
  var src = /^[a-z0-9_-]{1,20}$/i.test(new URLSearchParams(location.search).get("src") || "")
    ? "?src=" + new URLSearchParams(location.search).get("src") : "";
  location.replace("https://crawlerapp.dev/" + src);
})();
