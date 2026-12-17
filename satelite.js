/* Imagem de satélite do mapa de lotes — Esri (grátis) por baixo e, se houver chave,
 * a imagem do Google (Map Tiles API, satélite 2D) por cima, SÓ na área do condomínio
 * (menos pedidos = fica dentro da cota grátis do Google).
 *
 * Uso:  const camada = SKLSatelite.criarCamada(L, map, { limites: () => boundsDosLotes });
 *       camada é um L.LayerGroup: addTo(map) / map.removeLayer(camada) como antes.
 *
 * Volta para só Esri, sozinho, quando: não há chave; a sessão do Google não abre
 * (chave errada, cota do dia esgotada, sem internet); ou as imagens do Google
 * começam a falhar. Nada disso aparece como erro para o usuário.
 * Regras do Google seguidas: "Google Maps" + copyright do próprio Google no rodapé
 * do mapa; nada de guardar as imagens (o service worker não cacheia outro domínio).
 */
(function () {
  "use strict";

  var ESRI_URL = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
  var API_PADRAO = "https://tile.googleapis.com";
  var API = API_PADRAO;
  var CHAVE_SESSAO = "skl_satelite_google_sessao";
  var CHAVE_FALHA = "skl_satelite_google_falha";
  var ESPERA_APOS_FALHA_MS = 15 * 60 * 1000;

  function cfg() { return window.SKL_SATELITE_CONFIG || {}; }
  function marcaDaChave(chave) { return String(chave).slice(-8); }

  function escapar(texto) {
    return String(texto || "").replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function falhouHaPouco() {
    try {
      var t = Number(sessionStorage.getItem(CHAVE_FALHA) || 0);
      return t && Date.now() - t < ESPERA_APOS_FALHA_MS;
    } catch (e) { return false; }
  }
  function marcarFalha() {
    try { sessionStorage.setItem(CHAVE_FALHA, String(Date.now())); } catch (e) {}
    try { localStorage.removeItem(CHAVE_SESSAO); } catch (e) {}
  }

  function fetchComPrazo(url, opcoes, ms) {
    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, ms || 10000);
    var o = opcoes || {};
    if (ctrl) o.signal = ctrl.signal;
    return fetch(url, o).finally(function () { clearTimeout(timer); });
  }

  // Sessão vale ~2 semanas; guarda no aparelho e renova faltando 1 dia.
  function obterSessao(chave, forcarNova) {
    if (!forcarNova) {
      try {
        var s = JSON.parse(localStorage.getItem(CHAVE_SESSAO) || "null");
        if (s && s.marca === marcaDaChave(chave) && s.expira * 1000 > Date.now() + 86400000) {
          return Promise.resolve(s.session);
        }
      } catch (e) {}
    }
    var c = cfg();
    return fetchComPrazo(API + "/v1/createSession?key=" + encodeURIComponent(chave), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mapType: "satellite", language: c.idioma || "pt-BR", region: c.regiao || "BR" })
    }).then(function (r) {
      if (!r.ok) throw new Error("createSession " + r.status);
      return r.json();
    }).then(function (j) {
      if (!j || !j.session) throw new Error("createSession sem session");
      var expira = Number(j.expiry) || Math.floor(Date.now() / 1000) + 7 * 86400;
      try {
        localStorage.setItem(CHAVE_SESSAO, JSON.stringify({ session: j.session, expira: expira, marca: marcaDaChave(chave) }));
      } catch (e) {}
      return j.session;
    });
  }

  function criarCamada(L, map, opcoes) {
    opcoes = opcoes || {};
    var grupo = L.layerGroup();
    var esri = L.tileLayer(ESRI_URL, {
      minZoom: 0,
      maxZoom: 21,
      maxNativeZoom: 19,
      attribution: opcoes.atribuicaoEsri || "Imagem © Esri"
    });
    grupo.addLayer(esri);

    var estado = { fonte: "esri", motivo: "", google: null, atribuicao: "", viewport: {}, pedidosViewport: 0 };
    grupo._sklSatelite = estado;

    API = cfg()._api_teste || API_PADRAO; // só para teste local (servidor simulado)
    var chave = String(cfg().google_chave || "").trim();
    if (!chave) { estado.motivo = "sem chave"; return grupo; }
    if (falhouHaPouco()) { estado.motivo = "falhou há pouco"; return grupo; }
    if (typeof fetch !== "function") { estado.motivo = "sem fetch"; return grupo; }

    var google = null;
    var errosSeguidos = 0;
    var jaRenovou = false;
    var timerViewport = null;

    function boundsDoCondominio() {
      var b = typeof opcoes.limites === "function" ? opcoes.limites() : opcoes.limites;
      if (!b || !b.isValid || !b.isValid()) return null;
      return b.pad(opcoes.margem == null ? 0.25 : opcoes.margem);
    }

    function definirAtribuicao(texto) {
      if (!google) return;
      var nova = '<span class="skl-google-maps" style="font-weight:600" aria-label="Google Maps">Google Maps</span>' + (texto ? " · " + escapar(texto) : "");
      if (nova === estado.atribuicao) return;
      var ctrl = map.attributionControl;
      if (ctrl && map.hasLayer(google) && estado.atribuicao) ctrl.removeAttribution(estado.atribuicao);
      google.options.attribution = nova;
      if (ctrl && map.hasLayer(google)) ctrl.addAttribution(nova);
      estado.atribuicao = nova;
    }

    function desistir(motivo) {
      estado.motivo = motivo;
      estado.fonte = "esri";
      marcarFalha();
      if (google) {
        if (map.attributionControl && map.hasLayer(google) && estado.atribuicao) {
          map.attributionControl.removeAttribution(estado.atribuicao);
        }
        grupo.removeLayer(google);
        google.off();
      }
      google = null;
      estado.google = null;
      map.off("moveend", agendarViewport);
    }

    function urlDaSessao(session) {
      return API + "/v1/2dtiles/{z}/{x}/{y}?session=" + encodeURIComponent(session) + "&key=" + encodeURIComponent(chave);
    }

    // Copyright do Google + zoom máximo com imagem naquela área.
    function atualizarViewport(session) {
      if (!google || !map.hasLayer(google)) return;
      var z = Math.max(0, Math.min(22, Math.round(map.getZoom())));
      var b = map.getBounds();
      var n = Math.min(89.9, b.getNorth()), s = Math.max(-89.9, b.getSouth());
      var e = Math.max(-179.9, Math.min(179.9, b.getEast())), w = Math.max(-179.9, Math.min(179.9, b.getWest()));
      var c = map.getCenter();
      var ch = z + "|" + c.lat.toFixed(2) + "|" + c.lng.toFixed(2);
      var aplicar = function (j) {
        definirAtribuicao(j.copyright || "");
        var max = null;
        (j.maxZoomRects || []).forEach(function (r) {
          if (c.lat <= r.north && c.lat >= r.south && c.lng <= r.east && c.lng >= r.west) {
            max = Math.max(max == null ? 0 : max, Number(r.maxZoom) || 0);
          }
        });
        if (max != null && google) {
          max = Math.max(15, Math.min(22, max));
          if (google.options.maxNativeZoom !== max) {
            google.options.maxNativeZoom = max;
            if (typeof google._resetView === "function") google._resetView(); else google.redraw();
          }
        }
      };
      if (estado.viewport[ch]) { aplicar(estado.viewport[ch]); return; }
      estado.pedidosViewport++;
      fetchComPrazo(API + "/tile/v1/viewport?session=" + encodeURIComponent(session) + "&key=" + encodeURIComponent(chave) +
        "&zoom=" + z + "&north=" + n + "&south=" + s + "&east=" + e + "&west=" + w)
        .then(function (r) { if (!r.ok) throw new Error("viewport " + r.status); return r.json(); })
        .then(function (j) { estado.viewport[ch] = j; aplicar(j); })
        .catch(function () { /* sem viewport: mantém o último copyright e o zoom */ });
    }

    var sessaoAtual = "";
    function agendarViewport() {
      clearTimeout(timerViewport);
      timerViewport = setTimeout(function () { atualizarViewport(sessaoAtual); }, 500);
    }

    function ligar(session) {
      sessaoAtual = session;
      var limites = boundsDoCondominio();
      google = L.tileLayer(urlDaSessao(session), {
        minZoom: 0,
        maxZoom: 21,
        maxNativeZoom: 19,
        bounds: limites || undefined,
        attribution: '<span class="skl-google-maps" style="font-weight:600" aria-label="Google Maps">Google Maps</span>'
      });
      estado.atribuicao = google.options.attribution;
      estado.google = google;
      google.on("tileload", function () { errosSeguidos = 0; estado.fonte = "google"; estado.motivo = ""; });
      google.on("tileerror", function () {
        errosSeguidos++;
        if (errosSeguidos < 6) return;
        errosSeguidos = 0;
        if (!jaRenovou) {
          // sessão pode ter vencido antes do previsto: tenta uma nova uma vez
          jaRenovou = true;
          obterSessao(chave, true).then(function (s) {
            if (!google) return;
            sessaoAtual = s;
            google.setUrl(urlDaSessao(s));
          }).catch(function () { desistir("imagens do Google falhando"); });
        } else {
          desistir("imagens do Google falhando");
        }
      });
      grupo.addLayer(google);
      map.on("moveend", agendarViewport);
      grupo.on("add", agendarViewport);
      agendarViewport();
    }

    obterSessao(chave, false).then(ligar).catch(function (err) {
      desistir("sessão não abriu: " + (err && err.message || err));
    });
    return grupo;
  }

  window.SKLSatelite = { criarCamada: criarCamada };
})();
