// "Enviar mapa ao cliente" — mesmo arquivo na Central e no app do Corretor.
// Genérico: funciona em qualquer empreendimento com mapa interativo (mapas_3d) quando a função
// está ligada em Configurações (empreendimentos.config.mapa_cliente). Tudo passa pelas RPCs
// mapa_cliente_* (o banco decide quem pode o quê).
//
// Uso:
//   SKLMapaCliente.iniciar({ sb, empreendimentoId, central: bool, toast })  -> Promise<config>
//     Mostra os elementos [data-mc-mostrar] quando a função está ligada e liga os botões
//     [data-mc-acao="enviar"] (abre o envio) e [data-mc-acao="lista"] (abre a lista numa janela).
//   SKLMapaCliente.montarPainel(container)   -> interesses + links enviados dentro de uma página
//   SKLMapaCliente.montarConfig(container, { admin })  -> quadro de Configurações
//   SKLMapaCliente.sair()                      -> desliga o tempo real (logout/troca de empreendimento)
(function (global) {
  "use strict";

  var ctx = null;            // { sb, empreendimentoId, central, toast }
  var cfg = null;            // { ativo, mostrar_valor, mensagem, pagina, tem_mapa }
  var eu = { id: null, nome: "" };
  var empNome = "";
  var canal = null;
  var paineis = [];          // containers com o painel montado (redesenha no tempo real)
  var cacheNomes = new Map();
  var VALIDADES = [1, 2, 4, 8, 12, 24];
  var SITUACOES = { novo: "Novo", em_contato: "Em contato", concluido: "Concluído", descartado: "Descartado" };

  var MENSAGEM_PADRAO =
    "Olá, {cliente}! Aqui é {corretor}, do {empreendimento}.\n" +
    "Preparei o mapa interativo para você ver os lotes disponíveis, os valores e as fotos do empreendimento:\n" +
    "{link}\n\n" +
    "O link é pessoal e vale até {validade}. Se gostar de algum lote, toque em \"Tenho interesse\" no próprio mapa ou me chame aqui.";

  function h(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function el(html) { var d = document.createElement("div"); d.innerHTML = html.trim(); return d.firstChild; }
  function toast(m) { if (ctx && typeof ctx.toast === "function") ctx.toast(m); else alert(m); }
  function soDigitos(s) { return String(s || "").replace(/\D/g, ""); }
  function mascaraTelefone(v) {
    var d = soDigitos(v).slice(0, 11);
    if (d.length <= 2) return d.length ? "(" + d : "";
    if (d.length <= 6) return "(" + d.slice(0, 2) + ") " + d.slice(2);
    if (d.length <= 10) return "(" + d.slice(0, 2) + ") " + d.slice(2, 6) + "-" + d.slice(6);
    return "(" + d.slice(0, 2) + ") " + d.slice(2, 7) + "-" + d.slice(7);
  }
  function linkWhats(telefone, texto) {
    var d = soDigitos(telefone);
    var base = "https://wa.me/";
    if (d.length >= 10) base += (d.length <= 11 ? "55" + d : d);
    return base + "?text=" + encodeURIComponent(texto || "");
  }
  function dataHora(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    var hora = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    var hoje = new Date();
    if (d.toDateString() === hoje.toDateString()) return "hoje às " + hora;
    if (d.toDateString() === new Date(hoje.getTime() + 86400000).toDateString()) return "amanhã às " + hora;
    if (d.toDateString() === new Date(hoje.getTime() - 86400000).toDateString()) return "ontem às " + hora;
    return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) + " às " + hora;
  }
  function primeiroNome(n) { return String(n || "").trim().split(/\s+/)[0] || ""; }
  function erroAmigavel(e) {
    var m = (e && (e.message || e.details)) || String(e || "");
    if (/FORBIDDEN/.test(m)) return "Você não tem permissão para isso.";
    if (/Failed to fetch|NetworkError|network/i.test(m)) return "Sem conexão. Tente de novo.";
    return m || "Não foi possível concluir.";
  }
  function linkDoCodigo(codigo, pagina) {
    var base = pagina || (cfg && cfg.pagina) || "";
    if (!base) return "";
    return base + (base.indexOf("?") >= 0 ? "&" : "?") + "c=" + codigo;
  }
  function montarMensagem(modelo, v) {
    return String(modelo || MENSAGEM_PADRAO)
      .replace(/\{cliente\}/g, v.cliente || "")
      .replace(/\{corretor\}/g, v.corretor || "")
      .replace(/\{empreendimento\}/g, v.empreendimento || "")
      .replace(/\{link\}/g, v.link || "")
      .replace(/\{codigo\}/g, v.codigo || "")
      .replace(/\{validade\}/g, v.validade || "");
  }
  async function nomesDe(ids) {
    var faltam = ids.filter(function (id) { return id && !cacheNomes.has(id); });
    if (faltam.length) {
      var r = await ctx.sb.from("perfis").select("id, nome_exibicao").in("id", faltam);
      (r.data || []).forEach(function (p) { cacheNomes.set(p.id, p.nome_exibicao || "—"); });
      faltam.forEach(function (id) { if (!cacheNomes.has(id)) cacheNomes.set(id, "—"); });
    }
    return cacheNomes;
  }

  // ---------- início ----------
  async function iniciar(opcoes) {
    sair();
    ctx = opcoes;
    cfg = null;
    try {
      var u = await ctx.sb.auth.getUser();
      eu.id = u.data && u.data.user ? u.data.user.id : null;
      eu.nome = "";
      if (eu.id) {
        var p = await ctx.sb.from("perfis").select("nome_exibicao").eq("id", eu.id).maybeSingle();
        eu.nome = (p.data && p.data.nome_exibicao) || (u.data.user.user_metadata && u.data.user.user_metadata.nome_exibicao) || "";
      }
      var e = await ctx.sb.from("empreendimentos").select("nome").eq("id", ctx.empreendimentoId).maybeSingle();
      empNome = (e.data && e.data.nome) || "";
      var r = await ctx.sb.rpc("mapa_cliente_config", { p_empreendimento_id: ctx.empreendimentoId });
      if (r.error) throw r.error;
      cfg = r.data || null;
    } catch (err) {
      cfg = null;
    }
    var ligado = !!(cfg && cfg.ativo && cfg.tem_mapa);
    document.querySelectorAll("[data-mc-mostrar]").forEach(function (n) { n.hidden = !ligado; });
    document.querySelectorAll("[data-mc-acao]").forEach(function (b) {
      if (b._mcLigado) return;
      b._mcLigado = true;
      b.addEventListener("click", function () {
        if (b.getAttribute("data-mc-acao") === "enviar") abrirEnvio();
        else abrirLista();
      });
    });
    if (ligado) ligarTempoReal();
    atualizarSelo();
    return cfg;
  }
  function sair() {
    if (canal && ctx) { try { ctx.sb.removeChannel(canal); } catch (e) {} }
    canal = null;
    paineis = [];
  }
  function ligado() { return !!(cfg && cfg.ativo && cfg.tem_mapa); }

  // ---------- tempo real: cliente abriu / pré-cadastro novo ----------
  function ligarTempoReal() {
    var filtro = "empreendimento_id=eq." + ctx.empreendimentoId;
    canal = ctx.sb.channel("mapa-cliente-" + ctx.empreendimentoId)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "mapa_cliente_links", filter: filtro }, function (p) {
        var n = p.new || {}, a = p.old || {};
        if (n.aberto_em && !a.aberto_em && n.criado_por === eu.id) toast("👀 " + n.cliente_nome + " abriu o mapa que você enviou.");
        redesenharPaineis();
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "mapa_cliente_links", filter: filtro }, function () {
        redesenharPaineis();
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "mapa_cliente_interesses", filter: filtro }, function (p) {
        var n = p.new || {};
        toast("⭐ " + n.nome + " tem interesse" + (n.quadra ? " na Quadra " + n.quadra + ", Lote " + n.lote : "") + ".");
        redesenharPaineis();
        atualizarSelo();
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "mapa_cliente_interesses", filter: filtro }, function () {
        redesenharPaineis();
        atualizarSelo();
      })
      .subscribe();
  }
  // quantidade de pré-cadastros "novos" nos elementos [data-mc-selo]
  async function atualizarSelo() {
    var selos = document.querySelectorAll("[data-mc-selo]");
    if (!selos.length) return;
    var n = 0;
    if (ligado()) {
      var q = ctx.sb.from("mapa_cliente_interesses").select("id", { count: "exact", head: true })
        .eq("empreendimento_id", ctx.empreendimentoId).eq("situacao", "novo");
      if (!ctx.central) q = q.eq("corretor_id", eu.id);
      var r = await q;
      n = r.count || 0;
    }
    selos.forEach(function (s) { s.textContent = n; s.hidden = n === 0; });
  }

  // ---------- envio ----------
  function dialogo(id, conteudo, classe) {
    var d = document.getElementById(id);
    if (d) d.remove();
    d = el('<dialog id="' + id + '" class="mce-dialogo ' + (classe || "") + '"><button type="button" class="mce-fechar" aria-label="Fechar">×</button>' + conteudo + "</dialog>");
    document.body.appendChild(d);
    d.querySelector(".mce-fechar").addEventListener("click", function () { d.close(); });
    d.addEventListener("click", function (e) { if (e.target === d) d.close(); });
    d.addEventListener("close", function () { setTimeout(function () { d.remove(); }, 50); });
    return d;
  }

  function abrirEnvio(preenchido) {
    if (!ligado()) { toast("O envio do mapa ao cliente não está ligado."); return; }
    var horas = 24;
    var d = dialogo("mceEnvio",
      '<div class="mce-corpo">' +
      '<span class="mce-eyebrow">MAPA INTERATIVO</span><h2>Enviar mapa ao cliente</h2>' +
      '<p class="mce-sub">O cliente abre o mapa pelo link, sem instalar nada, e vê os lotes disponíveis, valores e fotos. Não vê simulação nem reserva.</p>' +
      '<form class="mce-form">' +
      '<label><span>Nome do cliente *</span><input name="nome" maxlength="120" required autocomplete="off" placeholder="Nome e sobrenome" /></label>' +
      '<label><span>Celular do cliente <small>(opcional)</small></span><input name="tel" inputmode="tel" maxlength="16" autocomplete="off" placeholder="(66) 99999-9999" /></label>' +
      '<p class="mce-aviso">Cadastre o celular para a Central conseguir falar com o cliente se precisar. Com ele, o WhatsApp já abre na conversa certa.</p>' +
      '<div class="mce-rotulo">Validade do link</div>' +
      '<div class="mce-chips">' + VALIDADES.map(function (v) {
        return '<button type="button" data-h="' + v + '" class="' + (v === horas ? "ativo" : "") + '">' + v + " h</button>";
      }).join("") + "</div>" +
      '<p class="mce-aviso mce-aviso-suave">Depois desse prazo o link para de abrir e o cliente precisa pedir outro. Gerar um link novo para o mesmo nome cancela o anterior.</p>' +
      '<div class="mce-erro" hidden></div>' +
      '<button type="submit" class="mce-botao">Gerar link</button>' +
      "</form>" +
      '<div class="mce-resultado" hidden></div>' +
      "</div>");
    var form = d.querySelector("form");
    if (preenchido) {
      form.nome.value = preenchido.nome || "";
      form.tel.value = preenchido.telefone ? mascaraTelefone(preenchido.telefone) : "";
    }
    form.tel.addEventListener("input", function () { form.tel.value = mascaraTelefone(form.tel.value); });
    d.querySelectorAll(".mce-chips button").forEach(function (b) {
      b.addEventListener("click", function () {
        horas = Number(b.getAttribute("data-h"));
        d.querySelectorAll(".mce-chips button").forEach(function (x) { x.classList.toggle("ativo", x === b); });
      });
    });
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var erro = d.querySelector(".mce-erro");
      var nome = form.nome.value.trim().replace(/\s+/g, " ");
      var tel = form.tel.value.trim();
      erro.hidden = true;
      if (nome.length < 2) { erro.textContent = "Informe o nome do cliente."; erro.hidden = false; form.nome.focus(); return; }
      if (tel && soDigitos(tel).length < 10) { erro.textContent = "Celular com DDD, ou deixe em branco."; erro.hidden = false; form.tel.focus(); return; }
      var botao = form.querySelector("button[type=submit]");
      botao.disabled = true; botao.textContent = "Gerando…";
      try {
        var r = await ctx.sb.rpc("mapa_cliente_criar_link", {
          p_empreendimento_id: ctx.empreendimentoId, p_cliente_nome: nome, p_cliente_telefone: tel || null, p_horas: horas
        });
        if (r.error) throw r.error;
        form.hidden = true;
        mostrarResultado(d, r.data, tel);
        redesenharPaineis();
      } catch (err) {
        erro.textContent = erroAmigavel(err); erro.hidden = false;
      } finally {
        botao.disabled = false; botao.textContent = "Gerar link";
      }
    });
    d.showModal();
    setTimeout(function () { if (!preenchido) form.nome.focus(); }, 60);
  }

  function textoDoLink(link) {
    var url = linkDoCodigo(link.codigo, link.pagina);
    return montarMensagem(cfg && cfg.mensagem, {
      cliente: primeiroNome(link.cliente_nome), corretor: eu.nome || "seu corretor", empreendimento: empNome,
      link: url, codigo: link.codigo, validade: dataHora(link.expira_em)
    });
  }

  function mostrarResultado(d, link, telefone) {
    var url = linkDoCodigo(link.codigo, link.pagina);
    var caixa = d.querySelector(".mce-resultado");
    caixa.hidden = false;
    caixa.innerHTML =
      '<div class="mce-codigo"><span>Código de acesso</span><strong>' + h(link.codigo) + "</strong>" +
      "<small>Vale até " + h(dataHora(link.expira_em)) + "</small></div>" +
      (url ? "" : '<p class="mce-erro">Falta o endereço da página do cliente nas configurações do empreendimento. Fale com a SKL.</p>') +
      '<label><span>Mensagem (pode editar antes de enviar)</span><textarea rows="8"></textarea></label>' +
      '<div class="mce-acoes">' +
      '<a class="mce-botao mce-whats" target="_blank" rel="noopener">Enviar pelo WhatsApp</a>' +
      '<button type="button" class="mce-botao mce-claro" data-copiar>Copiar mensagem</button>' +
      (navigator.share ? '<button type="button" class="mce-botao mce-claro" data-compartilhar>Compartilhar…</button>' : "") +
      "</div>" +
      (soDigitos(telefone).length >= 10 ? "" : '<p class="mce-aviso mce-aviso-suave">Sem celular: o WhatsApp abre para você escolher a conversa.</p>');
    var ta = caixa.querySelector("textarea");
    ta.value = textoDoLink(link);
    var whats = caixa.querySelector(".mce-whats");
    function atualizarWhats() { whats.href = linkWhats(telefone, ta.value); }
    ta.addEventListener("input", atualizarWhats);
    atualizarWhats();
    caixa.querySelector("[data-copiar]").addEventListener("click", function () { copiar(ta.value); });
    var comp = caixa.querySelector("[data-compartilhar]");
    if (comp) comp.addEventListener("click", function () {
      navigator.share({ text: ta.value }).catch(function () {});
    });
  }

  function copiar(texto) {
    var feito = function () { toast("Mensagem copiada."); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(texto).then(feito, function () { copiarAntigo(texto); feito(); });
    } else { copiarAntigo(texto); feito(); }
  }
  function copiarAntigo(texto) {
    var t = document.createElement("textarea");
    t.value = texto; t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select();
    try { document.execCommand("copy"); } catch (e) {}
    t.remove();
  }

  // ---------- lista (interesses + links enviados) ----------
  function abrirLista() {
    if (!ligado()) { toast("O envio do mapa ao cliente não está ligado."); return; }
    var d = dialogo("mceLista", '<div class="mce-corpo mce-corpo-largo"><span class="mce-eyebrow">MAPA INTERATIVO</span><h2>Mapa enviado aos clientes</h2><div class="mce-painel-aqui"></div></div>', "mce-dialogo-largo");
    d.addEventListener("close", function () {
      paineis = paineis.filter(function (p) { return p !== d.querySelector(".mce-painel-aqui"); });
    });
    montarPainel(d.querySelector(".mce-painel-aqui"));
    d.showModal();
  }

  function montarPainel(container) {
    if (!container) return;
    if (!ligado()) {
      container.innerHTML = '<p class="mce-vazio">O envio do mapa ao cliente está desligado. ' +
        (ctx && ctx.central ? "O administrador liga em Configurações." : "Peça à Central para ligar.") + "</p>";
      return;
    }
    if (paineis.indexOf(container) < 0) paineis.push(container);
    container._mcAba = container._mcAba || "interesses";
    container.innerHTML =
      '<div class="mce-topo-painel">' +
      '<div class="mce-abas"><button type="button" data-aba="interesses">⭐ Interesses</button><button type="button" data-aba="links">📤 Links enviados</button></div>' +
      '<button type="button" class="mce-botao mce-botao-auto" data-novo>Enviar mapa ao cliente</button>' +
      "</div>" +
      '<div class="mce-filtros"></div><div class="mce-lista"><p class="mce-vazio">Carregando…</p></div>';
    container.querySelectorAll("[data-aba]").forEach(function (b) {
      b.addEventListener("click", function () { container._mcAba = b.getAttribute("data-aba"); desenharPainel(container); });
    });
    container.querySelector("[data-novo]").addEventListener("click", function () { abrirEnvio(); });
    desenharPainel(container);
  }
  function redesenharPaineis() {
    paineis = paineis.filter(function (c) { return c.isConnected; });
    paineis.forEach(desenharPainel);
  }

  async function desenharPainel(container) {
    if (!container.isConnected || !container.querySelector(".mce-lista")) return;
    var aba = container._mcAba || "interesses";
    container.querySelectorAll("[data-aba]").forEach(function (b) { b.classList.toggle("ativo", b.getAttribute("data-aba") === aba); });
    var lista = container.querySelector(".mce-lista");
    var filtros = container.querySelector(".mce-filtros");
    try {
      if (aba === "interesses") await desenharInteresses(container, lista, filtros);
      else await desenharLinks(container, lista, filtros);
    } catch (err) {
      lista.innerHTML = '<p class="mce-erro">' + h(erroAmigavel(err)) + "</p>";
    }
  }

  async function desenharInteresses(container, lista, filtros) {
    container._mcSit = container._mcSit == null ? "abertos" : container._mcSit;
    filtros.innerHTML = '<select data-sit>' +
      '<option value="abertos">Novos e em contato</option><option value="novo">Só novos</option><option value="">Todos</option>' +
      '<option value="concluido">Concluídos</option><option value="descartado">Descartados</option></select>';
    var sel = filtros.querySelector("[data-sit]");
    sel.value = container._mcSit;
    sel.addEventListener("change", function () { container._mcSit = sel.value; desenharPainel(container); });

    var q = ctx.sb.from("mapa_cliente_interesses").select("*").eq("empreendimento_id", ctx.empreendimentoId)
      .order("criado_em", { ascending: false }).limit(200);
    if (container._mcSit === "abertos") q = q.in("situacao", ["novo", "em_contato"]);
    else if (container._mcSit) q = q.eq("situacao", container._mcSit);
    var r = await q;
    if (r.error) throw r.error;
    var linhas = r.data || [];
    if (ctx.central) await nomesDe(linhas.map(function (i) { return i.corretor_id; }));
    if (!linhas.length) {
      lista.innerHTML = '<p class="mce-vazio">Nenhum pré-cadastro aqui. Quando o cliente tocar em "Tenho interesse" no mapa, ele aparece nesta lista.</p>';
      return;
    }
    lista.innerHTML = linhas.map(function (i) {
      var tel = i.telefone ? mascaraTelefone(i.telefone) : "";
      return '<article class="mce-item mce-sit-' + h(i.situacao) + '" data-id="' + h(i.id) + '">' +
        '<div class="mce-item-topo"><strong>' + h(i.nome) + "</strong>" +
        '<span class="mce-selo-sit">' + h(SITUACOES[i.situacao] || i.situacao) + "</span></div>" +
        '<div class="mce-item-lote">' + (i.quadra ? "Quadra " + h(i.quadra) + " · Lote " + h(i.lote) : "Sem lote") + "</div>" +
        '<div class="mce-item-dados">' +
        (tel ? "<span>📱 " + h(tel) + "</span>" : "") +
        (i.email ? "<span>✉️ " + h(i.email) + "</span>" : "") +
        (i.cidade ? "<span>📍 " + h(i.cidade) + "</span>" : "") +
        (i.forma_pagamento ? "<span>💰 " + h(i.forma_pagamento) + "</span>" : "") +
        "</div>" +
        (i.mensagem ? '<p class="mce-item-msg">“' + h(i.mensagem) + "”</p>" : "") +
        '<div class="mce-item-rodape">' + h(dataHora(i.criado_em)) +
        (ctx.central ? " · enviado por " + h(cacheNomes.get(i.corretor_id) || "—") : "") + "</div>" +
        (i.nota ? '<p class="mce-item-nota">Anotação: ' + h(i.nota) + "</p>" : "") +
        '<div class="mce-item-acoes">' +
        (tel ? '<a class="mce-mini mce-mini-whats" target="_blank" rel="noopener" href="' + h(linkWhats(i.telefone, "Olá, " + primeiroNome(i.nome) + "! Recebi seu interesse" + (i.quadra ? " na Quadra " + i.quadra + ", Lote " + i.lote : "") + " pelo mapa do " + empNome + ".")) + '">WhatsApp</a>' : "") +
        '<select data-situacao>' + Object.keys(SITUACOES).map(function (k) {
          return '<option value="' + k + '"' + (k === i.situacao ? " selected" : "") + ">" + SITUACOES[k] + "</option>";
        }).join("") + "</select>" +
        '<button type="button" class="mce-mini" data-nota>Anotação</button>' +
        "</div></article>";
    }).join("");
    lista.querySelectorAll(".mce-item").forEach(function (art) {
      var id = art.getAttribute("data-id");
      art.querySelector("[data-situacao]").addEventListener("change", function (e) { mudarSituacao(id, e.target.value, null); });
      art.querySelector("[data-nota]").addEventListener("click", function () {
        var atual = (linhas.find(function (x) { return x.id === id; }) || {}).nota || "";
        var nota = prompt("Anotação sobre este cliente:", atual);
        if (nota == null) return;
        mudarSituacao(id, art.querySelector("[data-situacao]").value, nota);
      });
    });
  }
  async function mudarSituacao(id, situacao, nota) {
    var r = await ctx.sb.rpc("mapa_cliente_interesse_situacao", { p_id: id, p_situacao: situacao, p_nota: nota });
    if (r.error) { toast(erroAmigavel(r.error)); return; }
    toast("Atualizado.");
    redesenharPaineis();
    atualizarSelo();
  }

  async function desenharLinks(container, lista, filtros) {
    container._mcLinks = container._mcLinks || "todos";
    filtros.innerHTML = '<select data-lnk><option value="todos">Todos</option><option value="validos">Ainda valendo</option>' +
      '<option value="nao_abertos">Ainda não abertos</option><option value="vencidos">Vencidos ou cancelados</option></select>';
    var sel = filtros.querySelector("[data-lnk]");
    sel.value = container._mcLinks;
    sel.addEventListener("change", function () { container._mcLinks = sel.value; desenharPainel(container); });

    var r = await ctx.sb.from("mapa_cliente_links").select("*").eq("empreendimento_id", ctx.empreendimentoId)
      .order("criado_em", { ascending: false }).limit(200);
    if (r.error) throw r.error;
    var agora = Date.now();
    var linhas = (r.data || []).filter(function (l) {
      var vale = !l.cancelado_em && new Date(l.expira_em).getTime() > agora;
      if (container._mcLinks === "validos") return vale;
      if (container._mcLinks === "nao_abertos") return vale && !l.aberto_em;
      if (container._mcLinks === "vencidos") return !vale;
      return true;
    });
    if (ctx.central) await nomesDe(linhas.map(function (l) { return l.criado_por; }));
    if (!linhas.length) {
      lista.innerHTML = '<p class="mce-vazio">Nenhum link aqui.</p>';
      return;
    }
    lista.innerHTML = linhas.map(function (l) {
      var vale = !l.cancelado_em && new Date(l.expira_em).getTime() > agora;
      var sit = l.cancelado_em ? (l.cancelado_motivo === "substituido" ? "Trocado por um novo" : "Cancelado")
        : (vale ? "Vale até " + dataHora(l.expira_em) : "Venceu " + dataHora(l.expira_em));
      var aberto = l.aberto_em
        ? "👀 Aberto " + (l.acessos > 1 ? l.acessos + " vezes · último " + dataHora(l.ultimo_acesso_em) : dataHora(l.aberto_em))
        : "Ainda não abriu";
      return '<article class="mce-item' + (vale ? "" : " mce-item-apagado") + '" data-id="' + h(l.id) + '">' +
        '<div class="mce-item-topo"><strong>' + h(l.cliente_nome) + "</strong><code>" + h(l.codigo) + "</code></div>" +
        '<div class="mce-item-dados"><span>' + h(sit) + "</span><span>" + h(aberto) + "</span>" +
        (l.cliente_telefone ? "<span>📱 " + h(mascaraTelefone(l.cliente_telefone)) + "</span>" : "<span class=\"mce-falta\">sem celular</span>") +
        "</div>" +
        '<div class="mce-item-rodape">Enviado ' + h(dataHora(l.criado_em)) + " · " + l.validade_horas + " h" +
        (ctx.central ? " · por " + h(cacheNomes.get(l.criado_por) || "—") : "") + "</div>" +
        '<div class="mce-item-acoes">' +
        (vale && l.criado_por === eu.id ? '<button type="button" class="mce-mini" data-reenviar>Enviar de novo</button>' : "") +
        (!vale && l.criado_por === eu.id ? '<button type="button" class="mce-mini" data-novo-link>Gerar link novo</button>' : "") +
        (vale ? '<button type="button" class="mce-mini mce-mini-perigo" data-cancelar>Cancelar link</button>' : "") +
        "</div></article>";
    }).join("");
    lista.querySelectorAll(".mce-item").forEach(function (art) {
      var l = linhas.find(function (x) { return x.id === art.getAttribute("data-id"); });
      var b;
      if ((b = art.querySelector("[data-reenviar]"))) b.addEventListener("click", function () {
        var d = dialogo("mceEnvio", '<div class="mce-corpo"><span class="mce-eyebrow">MAPA INTERATIVO</span><h2>' + h(l.cliente_nome) + '</h2><div class="mce-resultado"></div></div>');
        mostrarResultado(d, { codigo: l.codigo, expira_em: l.expira_em, cliente_nome: l.cliente_nome, pagina: cfg.pagina }, l.cliente_telefone);
        d.showModal();
      });
      if ((b = art.querySelector("[data-novo-link]"))) b.addEventListener("click", function () {
        abrirEnvio({ nome: l.cliente_nome, telefone: l.cliente_telefone });
      });
      if ((b = art.querySelector("[data-cancelar]"))) b.addEventListener("click", async function () {
        if (!confirm("Cancelar o link de " + l.cliente_nome + "? Ele para de abrir na hora.")) return;
        var r2 = await ctx.sb.rpc("mapa_cliente_cancelar_link", { p_link_id: l.id });
        if (r2.error) { toast(erroAmigavel(r2.error)); return; }
        toast("Link cancelado.");
        redesenharPaineis();
      });
    });
  }

  // ---------- Configurações (administrador edita; os outros só veem) ----------
  function montarConfig(container, opcoes) {
    if (!container || !ctx) return;
    var admin = !!(opcoes && opcoes.admin);
    var c = cfg || {};
    if (!c.tem_mapa) {
      container.innerHTML = '<span class="mce-eyebrow">MAPA INTERATIVO</span><h2>Mapa ao cliente</h2>' +
        '<p class="mce-sub">Este empreendimento ainda não tem mapa interativo. Quando tiver, aqui dá para liberar o envio do mapa aos clientes por link.</p>';
      return;
    }
    container.innerHTML =
      '<span class="mce-eyebrow">MAPA INTERATIVO</span><h2>Mapa ao cliente</h2>' +
      '<p class="mce-sub">Corretores e Central enviam o mapa por um link pessoal, que vale de 1 a 24 horas. O cliente vê os lotes, os valores e as fotos, mas não vê simulação nem reserva. Pelo botão "Tenho interesse", ele faz um pré-cadastro que chega aqui na Central.</p>' +
      '<label class="mce-check"><input type="checkbox" data-ativo ' + (c.ativo ? "checked" : "") + (admin ? "" : " disabled") + " /> Ligar o envio do mapa ao cliente</label>" +
      '<label class="mce-check"><input type="checkbox" data-valor ' + (c.mostrar_valor !== false ? "checked" : "") + (admin ? "" : " disabled") + " /> Mostrar o valor dos lotes disponíveis</label>" +
      '<label><span>Mensagem padrão do envio</span><textarea rows="7" data-msg' + (admin ? "" : " disabled") + "></textarea></label>" +
      '<p class="mce-aviso mce-aviso-suave">Marcadores: {cliente} {corretor} {empreendimento} {link} {codigo} {validade}. Deixe em branco para usar o texto padrão.</p>' +
      '<div class="mce-rotulo">Prévia</div><pre class="mce-previa"></pre>' +
      (admin ? '<button type="button" class="mce-botao" data-salvar>Salvar</button>' : '<p class="mce-aviso mce-aviso-suave">Só o administrador altera estas opções.</p>');
    var ta = container.querySelector("[data-msg]");
    ta.value = c.mensagem || MENSAGEM_PADRAO;
    var previa = container.querySelector(".mce-previa");
    function atualizarPrevia() {
      previa.textContent = montarMensagem(ta.value.trim() || MENSAGEM_PADRAO, {
        cliente: "Maria", corretor: eu.nome || "Corretor", empreendimento: empNome,
        link: linkDoCodigo("K7P2QH") || "(link)", codigo: "K7P2QH", validade: dataHora(new Date(Date.now() + 24 * 3600 * 1000).toISOString())
      });
    }
    ta.addEventListener("input", atualizarPrevia);
    atualizarPrevia();
    var salvar = container.querySelector("[data-salvar]");
    if (salvar) salvar.addEventListener("click", async function () {
      var texto = ta.value.trim();
      if (texto === MENSAGEM_PADRAO.trim()) texto = "";
      if (texto && texto.indexOf("{link}") < 0) { toast("A mensagem precisa ter o marcador {link}."); return; }
      salvar.disabled = true;
      var r = await ctx.sb.rpc("mapa_cliente_configurar", {
        p_empreendimento_id: ctx.empreendimentoId,
        p_ativo: container.querySelector("[data-ativo]").checked,
        p_mensagem: texto || null,
        p_mostrar_valor: container.querySelector("[data-valor]").checked
      });
      salvar.disabled = false;
      if (r.error) { toast(erroAmigavel(r.error)); return; }
      cfg = r.data;
      toast("Configuração salva.");
      var ligadoAgora = ligado();
      document.querySelectorAll("[data-mc-mostrar]").forEach(function (n) { n.hidden = !ligadoAgora; });
      if (ligadoAgora && !canal) ligarTempoReal();
      redesenharPaineis();
    });
  }

  global.SKLMapaCliente = {
    iniciar: iniciar,
    sair: sair,
    ligado: ligado,
    abrirEnvio: function () { abrirEnvio(); },
    abrirLista: abrirLista,
    montarPainel: montarPainel,
    montarConfig: montarConfig,
    atualizarSelo: atualizarSelo
  };
})(window);
