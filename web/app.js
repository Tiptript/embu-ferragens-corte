/**
 * Aplicação Comercial Web Nativa — Embu Ferragens e Madeiras
 * Motor 100% client-side integrado na rota /plano-de-corte.
 * Preserva integralmente a lógica do solver 2-estágios, Pix EMV e extração IA (/api/gemini).
 */

(function () {
  'use strict';

  const DEFAULT_CONFIG = {
    admin_senha_hash: 'embu2026',
    proteger_motor_antes_whatsapp: false,
    // 1º WhatsApp (Principal — Presença Online / Orçamentos)
    whatsapp_loja: '5511952811775',
    whatsapp_secundario_display: '(11) 97805-7030',
    pix_chave: '123vini.dias@gmail.com',
    pix_titular: 'VINICIUS DIAS',
    pix_cidade: 'EMBU DAS ARTES',
    precos_mdf_chapa: {
      'MDF Branco TX 15mm': 238.0,
      'MDF Branco TX 18mm': 310.0,
      'MDF Branco TX 6mm (Fundo)': 190.0,
    },
    modo_cobranca_corte: 'por_corte',
    preco_por_corte: 4.0,
    preco_corte_por_chapa: 35.0,
    preco_fita_metro: 4.0,
    tipo_fita_padrao: 'Fita fina 0.40mm Branco TX',
    frete_motorista_padrao: 30.0,
    seccionadora_modelo: 'Tecmatic FIT 2.9',
    kerf_padrao: 4.0,
    refilo_padrao: 10.0,
    sentido_corte_padrao: 'comprimento',
  };

  const HARDWARE_OPTIONS = [
    'Corrediças telescópicas (par)',
    'Dobradiças caneco 35mm com amortecedor',
    'Pistões a gás para basculante',
    'Parafusos chipboard / buchas',
    'Cola de contato / cola PVA',
    'Puxadores perfil ou alça',
    'Fita de borda extra (rolo)',
    'Disco de serra Freud para MDF',
  ];

  const DEFAULT_PIECES = [
    { id: 'P1', nome: 'Lateral Armário', comprimento_mm: 1850, largura_mm: 500, quantidade: 2, fita: '1 Comprimento' },
    { id: 'P2', nome: 'Base / Tampo', comprimento_mm: 1350, largura_mm: 500, quantidade: 2, fita: '1 Comprimento' },
    { id: 'P3', nome: 'Prateleira Interna', comprimento_mm: 1320, largura_mm: 480, quantidade: 3, fita: '1 Comprimento' },
    { id: 'P4', nome: 'Porta de Giro', comprimento_mm: 1840, largura_mm: 445, quantidade: 3, fita: '4 Lados' },
  ];

  const STORAGE_KEY_CFG = 'embu_ferragens_config_v3';
  const STORAGE_KEY_LOGS = 'embu_ferragens_logs_v2';

  const state = {
    config: loadConfig(),
    pieces: DEFAULT_PIECES.map((p) => ({ ...p })),
    material: 'MDF Branco TX 15mm',
    chapaW: 2750,
    chapaH: 1850,
    kerf: 4,
    refilo: 10,
    retalhoMin: 150,
    allowRotation: true,
    inputMode: 'manual',
    activeTab: 'pedido',
    result: null,
    mapaLiberado: false,
    isAdmin: false,
    logistica: 'balcao',
    nomeCliente: '',
    enderecoEntrega: '',
    ferragensSelecionadas: [],
    pixPago: false,
    lastPixCode: '',
    lastTxId: '',
  };

  function track(name, params) {
    if (typeof window.embuTrackEvent === 'function') {
      window.embuTrackEvent(name, params || {});
    }
  }

  function loadConfig() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_CFG);
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          ...DEFAULT_CONFIG,
          ...parsed,
          precos_mdf_chapa: { ...DEFAULT_CONFIG.precos_mdf_chapa, ...(parsed.precos_mdf_chapa || {}) },
        };
      }
    } catch (_) {}
    return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  }

  function saveConfig() {
    try {
      localStorage.setItem(STORAGE_KEY_CFG, JSON.stringify(state.config));
    } catch (_) {}
  }

  function logEvent(tipo, detalhes) {
    try {
      const logs = JSON.parse(localStorage.getItem(STORAGE_KEY_LOGS) || '[]');
      logs.unshift({
        data: new Date().toLocaleString('pt-BR'),
        tipo,
        ...detalhes,
      });
      localStorage.setItem(STORAGE_KEY_LOGS, JSON.stringify(logs.slice(0, 100)));
    } catch (_) {}
  }

  function getLogs() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY_LOGS) || '[]');
    } catch (_) {
      return [];
    }
  }

  function brl(val) {
    return Number(val || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function toast(msg, isError = false) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => {
      el.className = 'toast';
    }, 3400);
  }

  function isMapaBloqueado() {
    return Boolean(state.config.proteger_motor_antes_whatsapp) && !state.mapaLiberado && !state.isAdmin;
  }

  // =========================================================
  // RENDERIZAÇÃO DA INTERFACE
  // =========================================================

  function switchTab(tabId) {
    state.activeTab = tabId;
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tabId);
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${tabId}`);
    });
    if (tabId === 'mapa') renderMapaTab();
    if (tabId === 'roteiro') renderRoteiroTab();
    if (tabId === 'checkout') renderCheckoutTab();
  }

  function switchInputMode(mode) {
    state.inputMode = mode;
    document.querySelectorAll('.mode-pill').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    document.querySelectorAll('.mode-section').forEach((s) => {
      s.style.display = s.id === `mode-${mode}` ? 'block' : 'none';
    });
  }

  function populateMaterials() {
    const sel = document.getElementById('selectMaterial');
    if (!sel) return;
    const precos = state.config.precos_mdf_chapa;
    sel.innerHTML = '';
    for (const [mat, preco] of Object.entries(precos)) {
      const opt = document.createElement('option');
      opt.value = mat;
      opt.textContent = `${mat} — ${brl(preco)} / chapa (est.)`;
      if (mat === state.material) opt.selected = true;
      sel.appendChild(opt);
    }
    if (!precos[state.material]) {
      state.material = Object.keys(precos)[0];
      sel.value = state.material;
    }
  }

  function renderPiecesTable() {
    const tbody = document.getElementById('piecesTbody');
    const summaryEl = document.getElementById('piecesSummary');
    if (!tbody) return;

    if (state.pieces.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px;">Nenhuma peça na lista. Adicione acima ou clique em "Carregar Exemplo".</td></tr>`;
    } else {
      tbody.innerHTML = state.pieces
        .map(
          (p, i) => `
          <tr>
            <td><input type="text" value="${escapeHtml(p.nome)}" data-idx="${i}" data-field="nome" /></td>
            <td><input type="number" min="20" max="2750" value="${p.comprimento_mm}" data-idx="${i}" data-field="comprimento_mm" /></td>
            <td><input type="number" min="20" max="1850" value="${p.largura_mm}" data-idx="${i}" data-field="largura_mm" /></td>
            <td><input type="number" min="1" max="500" value="${p.quantidade}" data-idx="${i}" data-field="quantidade" /></td>
            <td>
              <select data-idx="${i}" data-field="fita">
                ${['Sem fita', '1 Comprimento', '2 Comprimentos', '4 Lados']
                  .map((f) => `<option value="${f}" ${p.fita === f ? 'selected' : ''}>${f}</option>`)
                  .join('')}
              </select>
            </td>
            <td style="text-align:right;white-space:nowrap;">
              <button class="btn btn-danger btn-sm" data-del="${i}" title="Remover peça">Remover</button>
            </td>
          </tr>`
        )
        .join('');
    }

    const totalUn = state.pieces.reduce((s, p) => s + (Number(p.quantidade) || 0), 0);
    const areaLiquida =
      state.pieces.reduce(
        (s, p) => s + (Number(p.comprimento_mm) || 0) * (Number(p.largura_mm) || 0) * (Number(p.quantidade) || 0),
        0
      ) / 1_000_000;

    if (summaryEl) {
      summaryEl.innerHTML = `<b>${totalUn}</b> peças (${state.pieces.length} modelos) &nbsp;|&nbsp; Área líquida: <b>${areaLiquida.toFixed(2)} m²</b>`;
    }
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function calcularFitaMetros() {
    let total = 0;
    for (const p of state.pieces) {
      const w = Number(p.comprimento_mm) || 0;
      const h = Number(p.largura_mm) || 0;
      const q = Number(p.quantidade) || 0;
      if (p.fita === '1 Comprimento') total += (w / 1000) * q;
      else if (p.fita === '2 Comprimentos') total += ((2 * w) / 1000) * q;
      else if (p.fita === '4 Lados') total += ((2 * (w + h)) / 1000) * q;
    }
    return total;
  }

  // =========================================================
  // OTIMIZAÇÃO DE CORTE (100% NO NAVEGADOR)
  // =========================================================

  function executarOtimizacao() {
    const expanded = [];
    for (const row of state.pieces) {
      const w = Math.round(Number(row.comprimento_mm));
      const h = Math.round(Number(row.largura_mm));
      const q = Math.round(Number(row.quantidade));
      if (!w || !h || !q || w <= 0 || h <= 0 || q <= 0) continue;
      for (let i = 0; i < q; i++) {
        expanded.push({
          id: q > 1 ? `${row.id}__${i + 1}` : row.id,
          nome: row.nome,
          w,
          h,
          fita: row.fita,
        });
      }
    }

    if (expanded.length === 0) {
      toast('Adicione pelo menos uma peça válida antes de otimizar.', true);
      return;
    }

    const W = Math.round(state.chapaW - 2 * state.refilo);
    const H = Math.round(state.chapaH - 2 * state.refilo);
    const kerf = Math.round(state.kerf);

    const out = window.EmbuSolver.solve2Stage(expanded, W, H, kerf, state.allowRotation, state.refilo);
    if (out.error) {
      toast(out.error, true);
      return;
    }

    const cortesPorChapa = out.chapas.map((ch) =>
      window.EmbuSolver.sequenciaCortes(ch.faixas, W, H, kerf, state.refilo, state.refilo)
    );
    const totalCortes = cortesPorChapa.reduce((s, c) => s + c.length, 0);
    const areaNominal = out.chapas.length * state.chapaW * state.chapaH;
    const areaPecas = out.chapas.reduce((s, ch) => s + ch.pecas.reduce((a, p) => a + p.w * p.h, 0), 0);
    const aprovGlobal = areaNominal > 0 ? (areaPecas / areaNominal) * 100 : 0;
    const fitaMetros = calcularFitaMetros();

    state.result = {
      chapas: out.chapas,
      cortesPorChapa,
      totalCortes,
      tempoMs: out.tempoMs,
      W,
      H,
      chapaW: state.chapaW,
      chapaH: state.chapaH,
      refilo: state.refilo,
      kerf,
      totalPecas: expanded.length,
      fitaMetros,
      aprovGlobal,
      material: state.material,
    };
    state.mapaLiberado = false;
    state.lastTxId = `CORTE${String(Date.now()).slice(-6)}`;

    const fin = calcularFinanceiro();
    logEvent('Simulação de Corte', {
      cliente: state.nomeCliente || 'Marceneiro (Simulação)',
      material: state.material,
      chapas: out.chapas.length,
      aproveitamento: `${aprovGlobal.toFixed(1)}%`,
      totalPecas: expanded.length,
      valorTotal: fin.total,
    });

    track('cut_plan_optimize', {
      material: state.material,
      sheets: out.chapas.length,
      pieces: expanded.length,
      utilization_pct: Number(aprovGlobal.toFixed(1)),
    });

    renderResultBanner();
    toast(`Plano otimizado em ${out.tempoMs} ms: ${out.chapas.length} chapa(s) (${aprovGlobal.toFixed(1)}% útil).`);
  }

  function calcularFinanceiro() {
    if (!state.result) return null;
    const r = state.result;
    const qtdChapas = r.chapas.length;
    const precoUnit = Number(state.config.precos_mdf_chapa[r.material] || 238.0);
    const valorMdf = precoUnit * qtdChapas;

    let valorCorte = 0;
    let labelCorte = '';
    let zapCorte = '';
    if (state.config.modo_cobranca_corte === 'por_corte') {
      const pu = Number(state.config.preco_por_corte || 4.0);
      valorCorte = r.totalCortes * pu;
      labelCorte = `Corte ${state.config.seccionadora_modelo} (${r.totalCortes} cortes × ${brl(pu)})`;
      zapCorte = `• Serviço de Corte (${r.totalCortes} cortes na ${state.config.seccionadora_modelo} x ${brl(pu)}): ${brl(valorCorte)}`;
    } else {
      const pc = Number(state.config.preco_corte_por_chapa || 35.0);
      valorCorte = qtdChapas * pc;
      labelCorte = `Corte Seccionadora (${qtdChapas} chapa(s) × ${brl(pc)})`;
      zapCorte = `• Serviço de Corte (${qtdChapas} chapa(s)): ${brl(valorCorte)}`;
    }

    const taxaFita = Number(state.config.preco_fita_metro || 4.0);
    const valorFita = taxaFita * r.fitaMetros;
    const valorFrete = state.logistica === 'entrega' ? Number(state.config.frete_motorista_padrao || 30.0) : 0;
    const total = valorMdf + valorCorte + valorFita + valorFrete;

    return {
      qtdChapas,
      precoUnit,
      valorMdf,
      valorCorte,
      labelCorte,
      zapCorte,
      taxaFita,
      valorFita,
      valorFrete,
      total,
    };
  }

  function renderResultBanner() {
    const el = document.getElementById('resultBanner');
    if (!el) return;
    if (!state.result) {
      el.innerHTML = '';
      return;
    }
    const r = state.result;
    const fin = calcularFinanceiro();
    el.innerHTML = `
      <div class="banner-success">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
          <div>
            <div class="banner-success__title">Plano de Corte Grátis Gerado com Sucesso</div>
            <div class="banner-success__meta">
              <b>${r.chapas.length} chapa(s)</b> de ${escapeHtml(r.material)} &nbsp;·&nbsp;
              Aproveitamento: <b>${r.aprovGlobal.toFixed(1)}%</b> &nbsp;·&nbsp;
              Cortes: <b>${r.totalCortes}</b> &nbsp;·&nbsp;
              Estimativa: <b class="banner-success__price">${brl(fin.total)}</b> &nbsp;·&nbsp;
              Tempo: <b>${r.tempoMs} ms</b>
            </div>
            <div class="banner-success__note">
              <b>Aviso:</b> Os preços exibidos são estimativos e devem ser confirmados no atendimento da loja antes do pagamento.
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-primary btn-sm" id="btnGoFullscreen">Ver em Tela Cheia</button>
            <button class="btn btn-secondary btn-sm" id="btnGoMapa">Mapa &amp; Roteiro</button>
            <button class="btn btn-whatsapp btn-sm" style="width:auto;" id="btnGoCheckout">Enviar no WhatsApp</button>
          </div>
        </div>
      </div>`;
    document.getElementById('btnGoFullscreen')?.addEventListener('click', () => openFullscreenViewer(0));
    document.getElementById('btnGoMapa')?.addEventListener('click', () => switchTab('mapa'));
    document.getElementById('btnGoCheckout')?.addEventListener('click', () => switchTab('checkout'));
  }

  /**
   * Renderiza a lista de cortes em arco-íris (Vermelho -> Violeta) para o card do mapa,
   * aba Roteiro e visualizador em Tela Cheia.
   */
  function renderRainbowCutListHtml(cortes, twoCols = false) {
    const total = cortes.length;
    const c1 = cortes.filter((c) => c.estagio === 1);
    const c2 = cortes.filter((c) => c.estagio === 2);

    const makeItem = (c, isStage1) => {
      const color = window.EmbuSolver.getRainbowCutColor(c.ordem, total);
      const label = isStage1
        ? `Corte horizontal em <b>Y = ${c.y1} mm</b>`
        : `Destopar em <b>X = ${c.x1} mm</b> <span style="color:var(--text-muted);">(Y=${c.y1}–${c.y2})</span>`;
      const pill = isStage1 ? 'Tira' : 'Destopo';
      return `<li class="cut-item" style="border-left:4px solid ${color};">
        <span class="cut-badge-rainbow" style="background:${color};">${c.ordem}</span>
        <span>${label}</span>
        <span class="cut-stage-pill">${pill}</span>
      </li>`;
    };

    const fase1Html = `
      <div>
        <div class="roteiro-group-label">Fase 1: Tiras Longitudinais (Ponta a Ponta)</div>
        <ul class="cut-list">
          ${c1.length === 0 ? `<li class="cut-item">Faixa única na altura útil da chapa</li>` : c1.map((c) => makeItem(c, true)).join('')}
        </ul>
      </div>`;

    const fase2Html = `
      <div>
        <div class="roteiro-group-label">Fase 2: Destopos nas Tiras</div>
        <ul class="cut-list">
          ${c2.length === 0 ? `<li class="cut-item">Sem destopos adicionais</li>` : c2.map((c) => makeItem(c, false)).join('')}
        </ul>
      </div>`;

    return twoCols ? `<div class="grid-2">${fase1Html}${fase2Html}</div>` : `${fase1Html}${fase2Html}`;
  }

  function renderRainbowLegendHtml(totalCortesExemplo = null) {
    const endTxt = totalCortesExemplo ? `${totalCortesExemplo}º Violeta` : 'Último: Violeta';
    return `
      <div class="rainbow-legend">
        <span style="font-weight:800;color:var(--choc-900);">Guia Arco-Íris:</span>
        <span style="font-weight:700;color:#DC2626;">1º Vermelho</span>
        <div class="rainbow-bar"></div>
        <span style="font-weight:700;color:#6D28D9;">${endTxt}</span>
        <span style="color:var(--text-muted);font-size:0.8rem;">Siga as cores na ordem 1, 2, 3… · Toque em qualquer chapa para <b>Tela Cheia + Zoom</b></span>
      </div>`;
  }

  // =========================================================
  // ABA 2: MAPA DO CORTE + ROTEIRO INTEGRADO
  // =========================================================

  function renderMapaTab() {
    const container = document.getElementById('mapaContent');
    if (!container) return;

    if (!state.result) {
      container.innerHTML = `<div class="banner-info">Vá na aba <b>Pedido &amp; Peças</b> e clique em <b>Otimizar Corte e Gerar Orçamento</b> para visualizar seu plano de corte gratuitamente.</div>`;
      return;
    }

    const r = state.result;
    const kpiHtml = `
      <div class="grid-4" style="margin-bottom:18px;">
        <div class="kpi-card"><div class="kpi-label">Chapas Necessárias</div><div class="kpi-value highlight">${r.chapas.length} chapa(s)</div></div>
        <div class="kpi-card"><div class="kpi-label">Aproveitamento</div><div class="kpi-value success">${r.aprovGlobal.toFixed(1)}%</div></div>
        <div class="kpi-card"><div class="kpi-label">Total de Peças</div><div class="kpi-value">${r.totalPecas} un</div></div>
        <div class="kpi-card"><div class="kpi-label">Fita de Borda</div><div class="kpi-value">${r.fitaMetros.toFixed(1)} m</div></div>
      </div>`;

    if (isMapaBloqueado()) {
      container.innerHTML =
        kpiHtml +
        `
        <div class="banner-lock">
          <h3 style="color:var(--choc-900);margin-bottom:8px;">Desenho Técnico e Mapa de Corte Protegidos</h3>
          <p style="color:var(--text-muted);max-width:620px;margin:0 auto 18px auto;font-size:0.94rem;">
            O cálculo das suas peças foi concluído com alta precisão (aproveitamento exibido acima).<br>
            Confirme o pedido na aba de orçamento para liberar os desenhos técnicos.
          </p>
          <button class="btn btn-primary" id="btnUnlockFromMapa">Ir para Orçamento e WhatsApp</button>
        </div>`;
      document.getElementById('btnUnlockFromMapa')?.addEventListener('click', () => switchTab('checkout'));
      return;
    }

    container.innerHTML =
      kpiHtml +
      `<div class="card" style="padding:14px 18px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;">
        <div>
          <div style="font-weight:700;color:var(--success-text);font-size:0.96rem;">Mapa &amp; Roteiro Liberados — Otimizado para Celular e Oficina</div>
          <div style="font-size:0.84rem;color:var(--text-muted);">Abra em <b>Tela Cheia</b> para passar de página deslizando o dedo e dar zoom, ou baixe a imagem PNG em alta resolução.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" id="btnOpenFsFromMapa">Tela Cheia (Passar Páginas)</button>
          <button class="btn btn-secondary btn-sm" id="btnDlGuiaFromMapa">Baixar Guia Completo (PNG)</button>
          <button class="btn btn-whatsapp btn-sm" style="width:auto;" id="btnGoZapFromMapa">Enviar no WhatsApp</button>
        </div>
      </div>` +
      renderRainbowLegendHtml() +
      `<div id="chapasCanvasList"></div>`;

    document.getElementById('btnOpenFsFromMapa')?.addEventListener('click', () => openFullscreenViewer(0));
    document.getElementById('btnDlGuiaFromMapa')?.addEventListener('click', () => {
      const tmp = gerarCanvasGuiaAtual();
      downloadCanvasPng(tmp, 'guia_plano_de_corte_embu.png');
    });
    document.getElementById('btnGoZapFromMapa')?.addEventListener('click', () => switchTab('checkout'));

    const listEl = document.getElementById('chapasCanvasList');

    r.chapas.forEach((ch, idx) => {
      const cortes = r.cortesPorChapa[idx] || [];
      const card = document.createElement('div');
      card.className = 'chapa-card';
      card.innerHTML = `
        <div class="card-header">
          <div>
            <div class="card-title">Chapa #${idx + 1} de ${r.chapas.length} — ${escapeHtml(r.material)} (${r.chapaW} × ${r.chapaH} mm)</div>
            <div class="card-subtitle" id="chapaMeta_${idx}">Renderizando...</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-primary btn-sm" id="btnFsChapa_${idx}">Tela Cheia</button>
            <button class="btn btn-secondary btn-sm" id="btnDlChapa_${idx}">Baixar PNG</button>
          </div>
        </div>
        <div class="mapa-roteiro-split">
          <div>
            <canvas class="chapa-canvas" id="canvasChapa_${idx}" title="Clique para abrir em Tela Cheia com Zoom"></canvas>
          </div>
          <div class="roteiro-inline-box">
            <div style="font-weight:800;color:var(--choc-900);font-size:0.9rem;margin-bottom:8px;">Ordem de Corte — Chapa #${idx + 1} (${cortes.length} cortes)</div>
            ${renderRainbowCutListHtml(cortes, false)}
          </div>
        </div>`;
      listEl.appendChild(card);

      const canvas = document.getElementById(`canvasChapa_${idx}`);
      const meta = window.EmbuSolver.renderChapaCanvas(canvas, ch, {
        chapaW: r.chapaW,
        chapaH: r.chapaH,
        refilo: r.refilo,
        kerf: r.kerf,
        chapaIdx: idx + 1,
        totalChapas: r.chapas.length,
        materialNome: r.material,
        retalhoMin: state.retalhoMin,
        cortes,
      });

      const maiorSobra = meta.sobras[0];
      const sobraTxt = maiorSobra
        ? ` | Maior Sobra Limpa: ${maiorSobra.w} × ${maiorSobra.h} mm (${((maiorSobra.w * maiorSobra.h) / 1_000_000).toFixed(3)} m²)`
        : '';
      document.getElementById(`chapaMeta_${idx}`).textContent = `Aproveitamento: ${meta.aprovPct.toFixed(1)}% | Cortes: ${cortes.length}${sobraTxt}`;

      canvas.addEventListener('click', () => openFullscreenViewer(idx));
      document.getElementById(`btnFsChapa_${idx}`).addEventListener('click', () => openFullscreenViewer(idx));
      document.getElementById(`btnDlChapa_${idx}`).addEventListener('click', () => {
        downloadCanvasPng(canvas, `plano_corte_embu_chapa_${idx + 1}.png`);
      });
    });
  }

  // =========================================================
  // VISUALIZADOR TELA CHEIA COM PAGINAÇÃO, SWIPE E ZOOM
  // =========================================================

  const fsState = {
    open: false,
    page: 0,
    zoom: 1,
    showGuide: true,
    touchStartX: 0,
    touchStartY: 0,
  };

  function openFullscreenViewer(pageIdx = 0) {
    if (!state.result || !state.result.chapas.length) {
      toast('Otimize um plano de corte primeiro.', true);
      return;
    }
    fsState.open = true;
    fsState.page = Math.max(0, Math.min(pageIdx, state.result.chapas.length - 1));
    fsState.zoom = 1;
    const modal = document.getElementById('fullscreenViewer');
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    renderFullscreenPage();
  }

  function closeFullscreenViewer() {
    fsState.open = false;
    const modal = document.getElementById('fullscreenViewer');
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
  }

  function renderFullscreenPage() {
    if (!state.result) return;
    const r = state.result;
    const total = r.chapas.length;
    const idx = fsState.page;
    const ch = r.chapas[idx];
    const cortes = r.cortesPorChapa[idx] || [];

    document.getElementById('fsTitle').textContent = `Chapa #${idx + 1} de ${total} — ${r.material}`;
    document.getElementById('fsSubtitle').textContent = `${r.chapaW}×${r.chapaH} mm · ${cortes.length} cortes (Vermelho 1º → Violeta ${cortes.length}º) · Zoom ${Math.round(fsState.zoom * 100)}%`;

    const canvas = document.getElementById('fsCanvas');
    window.EmbuSolver.renderChapaCanvas(canvas, ch, {
      chapaW: r.chapaW,
      chapaH: r.chapaH,
      refilo: r.refilo,
      kerf: r.kerf,
      chapaIdx: idx + 1,
      totalChapas: total,
      materialNome: r.material,
      retalhoMin: state.retalhoMin,
      cortes,
    });

    applyFullscreenZoom();

    const guidePanel = document.getElementById('fsGuidePanel');
    const toggleBtn = document.getElementById('fsToggleGuide');
    guidePanel.style.display = fsState.showGuide ? 'block' : 'none';
    if (toggleBtn) toggleBtn.textContent = fsState.showGuide ? 'Ocultar Roteiro' : 'Mostrar Roteiro';
    if (fsState.showGuide) {
      guidePanel.innerHTML =
        `<div style="font-weight:800;color:var(--choc-900);font-size:0.96rem;margin-bottom:10px;">Roteiro de Corte — Chapa #${idx + 1} (${escapeHtml(state.config.seccionadora_modelo)})</div>` +
        renderRainbowLegendHtml(cortes.length) +
        renderRainbowCutListHtml(cortes, true);
    }

    const prevBtn = document.getElementById('fsPrev');
    const nextBtn = document.getElementById('fsNext');
    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx >= total - 1;

    const dotsEl = document.getElementById('fsPageDots');
    if (dotsEl) {
      dotsEl.innerHTML = r.chapas
        .map(
          (_, i) =>
            `<button type="button" class="fs-page-dot ${i === idx ? 'active' : ''}" data-fs-page="${i}">Chapa ${i + 1}</button>`
        )
        .join('');
    }
  }

  function applyFullscreenZoom() {
    const canvas = document.getElementById('fsCanvas');
    const wrap = document.getElementById('fsCanvasWrap');
    if (!canvas || !wrap) return;
    canvas.style.height = 'auto';
    if (fsState.zoom <= 1) {
      canvas.style.width = '100%';
      canvas.style.maxWidth = '1180px';
      wrap.style.justifyContent = 'center';
    } else {
      canvas.style.width = `${Math.round(fsState.zoom * 100)}%`;
      canvas.style.maxWidth = 'none';
      wrap.style.justifyContent = 'flex-start';
    }
    const r = state.result;
    if (r) {
      const cortes = r.cortesPorChapa[fsState.page] || [];
      document.getElementById('fsSubtitle').textContent = `${r.chapaW}×${r.chapaH} mm · ${cortes.length} cortes (Vermelho 1º → Violeta ${cortes.length}º) · Zoom ${Math.round(fsState.zoom * 100)}%`;
    }
  }

  function gerarCanvasGuiaAtual(targetCanvas = null) {
    const canvas = targetCanvas || document.createElement('canvas');
    window.EmbuSolver.renderGuiaCompletoCanvas(canvas, state.result, {
      cliente: (state.nomeCliente || '').trim() || 'Marceneiro / Cliente',
      seccionadora: state.config.seccionadora_modelo,
      retalhoMin: state.retalhoMin,
    });
    return canvas;
  }

  function canvasToBlob(canvas) {
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
  }

  async function copiarCanvasParaClipboard(canvas) {
    if (!navigator.clipboard || typeof window.ClipboardItem === 'undefined') return false;
    try {
      const blob = await canvasToBlob(canvas);
      if (!blob) return false;
      await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
      return true;
    } catch (_) {
      return false;
    }
  }

  function downloadCanvasPng(canvas, filename) {
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = filename;
    a.click();
    toast(`Imagem ${filename} baixada.`);
  }

  // =========================================================
  // ABA 3: ROTEIRO DA SECCIONADORA
  // =========================================================

  function renderRoteiroTab() {
    const container = document.getElementById('roteiroContent');
    if (!container) return;

    if (!state.result) {
      container.innerHTML = `<div class="banner-info">Calcule o plano de corte na aba <b>Pedido &amp; Peças</b> para gerar a sequência exata da ${escapeHtml(state.config.seccionadora_modelo)}.</div>`;
      return;
    }

    if (isMapaBloqueado()) {
      container.innerHTML = `
        <div class="banner-lock">
          <h3 style="color:var(--choc-900);margin-bottom:8px;">Roteiro da Seccionadora Protegido</h3>
          <p style="color:var(--text-muted);max-width:620px;margin:0 auto 18px auto;font-size:0.94rem;">
            A sequência técnica de 2 estágios (tiras longitudinais e destopos) para o operador da <b>${escapeHtml(state.config.seccionadora_modelo)}</b> é liberada após a confirmação do pedido no WhatsApp.
          </p>
          <button class="btn btn-primary" id="btnUnlockFromRoteiro">Ir para Orçamento e WhatsApp</button>
        </div>`;
      document.getElementById('btnUnlockFromRoteiro')?.addEventListener('click', () => switchTab('checkout'));
      return;
    }

    const r = state.result;
    let html = `
      <div class="card">
        <div class="card-header" style="margin-bottom:4px;">
          <div>
            <div class="card-title">Sequência de Cortes de 2 Estágios — ${escapeHtml(state.config.seccionadora_modelo)}</div>
            <div class="card-subtitle">Primeiro corte no comprimento (${r.chapaW} mm) · Espessura da serra ${r.kerf} mm · Refilo ${r.refilo} mm nas bordas.</div>
          </div>
          <button class="btn btn-primary btn-sm" id="btnOpenFsFromRoteiro">Abrir em Tela Cheia</button>
        </div>
      </div>` + renderRainbowLegendHtml();

    r.chapas.forEach((_, idx) => {
      const cortes = r.cortesPorChapa[idx] || [];
      html += `
        <div class="card">
          <div class="card-header">
            <div class="card-title">Chapa #${idx + 1} (${cortes.length} passadas de lâmina)</div>
            <button class="btn btn-secondary btn-sm" data-rot-fs="${idx}">Ver Chapa #${idx + 1} em Tela Cheia</button>
          </div>
          ${renderRainbowCutListHtml(cortes, true)}
        </div>`;
    });

    container.innerHTML = html;
    document.getElementById('btnOpenFsFromRoteiro')?.addEventListener('click', () => openFullscreenViewer(0));
    container.querySelectorAll('[data-rot-fs]').forEach((btn) => {
      btn.addEventListener('click', () => openFullscreenViewer(Number(btn.dataset.rotFs)));
    });
  }

  // =========================================================
  // ABA 4: ORÇAMENTO, FERRAGENS, PIX & WHATSAPP
  // =========================================================

  function renderCheckoutTab() {
    const container = document.getElementById('checkoutContent');
    if (!container) return;

    if (!state.result) {
      const totalPcs = state.pieces.reduce((s, p) => s + (Number(p.quantidade) || 0), 0);
      const area =
        state.pieces.reduce((s, p) => s + (Number(p.comprimento_mm) || 0) * (Number(p.largura_mm) || 0) * (Number(p.quantidade) || 0), 0) /
        1_000_000;
      const chapasEst = Math.max(1, Math.ceil(area / (((state.chapaW * state.chapaH) / 1_000_000) * 0.85)));
      const precoChapa = Number(state.config.precos_mdf_chapa[state.material] || 238.0);
      const estCorte =
        state.config.modo_cobranca_corte === 'por_corte'
          ? chapasEst * 8 * Number(state.config.preco_por_corte || 4.0)
          : chapasEst * Number(state.config.preco_corte_por_chapa || 35.0);

      container.innerHTML = `
        <div class="card">
          <div class="card-title" style="margin-bottom:6px;">Estimativa Preliminar de Orçamento</div>
          <div class="card-subtitle" style="margin-bottom:14px;">Clique em <b>Otimizar Agora e Gerar Guia</b> para calcular o plano de corte gratuito, a imagem PNG das chapas e o orçamento estimado.</div>
          <div class="banner-warn"><b>Aviso:</b> Os preços exibidos no site são estimativos e devem ser confirmados no atendimento da loja antes do pagamento.</div>
          <div class="invoice-box">
            <div class="invoice-row"><span>Material Selecionado:</span><b>${escapeHtml(state.material)}</b></div>
            <div class="invoice-row"><span>Total de Peças:</span><b>${totalPcs} un (${area.toFixed(2)} m²)</b></div>
            <div class="invoice-row"><span>Estimativa de Chapas:</span><b>~${chapasEst} chapa(s)</b></div>
            <div class="invoice-total"><span>Estimativa:</span><span>~${brl(chapasEst * precoChapa + estCorte)}</span></div>
          </div>
          <div style="margin-top:16px;">
            <button class="btn btn-cta" id="btnCalcFromCheckout">Otimizar Agora e Gerar Guia</button>
          </div>
        </div>`;
      document.getElementById('btnCalcFromCheckout')?.addEventListener('click', () => {
        executarOtimizacao();
        renderCheckoutTab();
      });
      return;
    }

    const r = state.result;
    const fin = calcularFinanceiro();
    const fretePadrao = Number(state.config.frete_motorista_padrao || 30.0);

    const codigoPix = window.EmbuPix.gerarPixBrCode({
      chavePix: state.config.pix_chave,
      nomeRecebedor: state.config.pix_titular,
      cidade: state.config.pix_cidade,
      valor: fin.total,
      txid: state.lastTxId || 'CORTEEMBU',
    });
    state.lastPixCode = codigoPix;

    const bloqueado = isMapaBloqueado();

    const hardwareChecksHtml = HARDWARE_OPTIONS.map((item, idx) => {
      const checked = state.ferragensSelecionadas.includes(item) ? 'checked' : '';
      return `
        <label class="hardware-chip">
          <input type="checkbox" class="chk-hardware-item" data-hw-idx="${idx}" value="${escapeHtml(item)}" ${checked} />
          <span>${escapeHtml(item)}</span>
        </label>`;
    }).join('');

    container.innerHTML = `
      <div class="banner-warn">
        <b>Atenção sobre valores:</b> O plano de corte é <b>100% gratuito</b>. Os valores de chapas, cortes, fita de borda e frete abaixo são <b>estimativos e devem ser confirmados com a loja no WhatsApp antes de efetuar o pagamento</b>.
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-title" style="margin-bottom:12px;">1. Dados de Retirada / Entrega e Ferragens</div>
          <div class="field">
            <label>Seu Nome ou Nome da Marcenaria</label>
            <input type="text" id="chkNome" value="${escapeHtml(state.nomeCliente)}" placeholder="Ex: Marcenaria Silva" />
          </div>
          <div class="field">
            <label>Como deseja receber seu MDF cortado?</label>
            <select id="chkLogistica">
              <option value="balcao" ${state.logistica === 'balcao' ? 'selected' : ''}>Retirar no Balcão da Loja (Embu das Artes — R$ 0,00)</option>
              <option value="entrega" ${state.logistica === 'entrega' ? 'selected' : ''}>Entrega pelo Motorista da Loja (+ ${brl(fretePadrao)} — Embu e Região)</option>
            </select>
          </div>
          <div class="field" id="wrapEndereco" style="display:${state.logistica === 'entrega' ? 'flex' : 'none'};">
            <label>Endereço completo da obra ou marcenaria</label>
            <textarea id="chkEndereco" rows="2" placeholder="Rua, número, bairro e cidade...">${escapeHtml(state.enderecoEntrega)}</textarea>
          </div>

          <div class="field" style="margin-top:12px;">
            <label>Aproveite a mesma viagem — incluir ferragens e insumos no orçamento (opcional)</label>
            <div class="hardware-grid">${hardwareChecksHtml}</div>
          </div>

          <div class="invoice-box">
            <div style="font-weight:700;color:var(--choc-900);margin-bottom:8px;">Orçamento Estimado (Sujeito à Confirmação)</div>
            <div class="invoice-row"><span>MDF (${fin.qtdChapas}× ${escapeHtml(r.material)})</span><b>${brl(fin.valorMdf)}</b></div>
            <div class="invoice-row"><span>${escapeHtml(fin.labelCorte)}</span><b>${brl(fin.valorCorte)}</b></div>
            <div class="invoice-row"><span>Fita 0,40mm (${r.fitaMetros.toFixed(1)} m × ${brl(fin.taxaFita)}/m)</span><b>${brl(fin.valorFita)}</b></div>
            ${fin.valorFrete > 0 ? `<div class="invoice-row"><span>Frete Motorista</span><b>${brl(fin.valorFrete)}</b></div>` : ''}
            <div class="invoice-total"><span>TOTAL ESTIMADO</span><span>${brl(fin.total)}</span></div>
            <div class="invoice-note">* Confirme preços, ferragens adicionais e estoque com o vendedor no WhatsApp antes de pagar.</div>
          </div>
        </div>

        <div class="card">
          <div class="card-title" style="margin-bottom:4px;">2. Pagamento no PIX (Após Confirmação dos Preços)</div>
          <div class="card-subtitle" style="margin-bottom:12px;">Titular: <b>${escapeHtml(state.config.pix_titular)}</b> · ${escapeHtml(state.config.pix_cidade)}</div>

          <div style="font-size:0.84rem;font-weight:700;color:var(--text-muted);">Pix Copia e Cola (Estimado ${brl(fin.total)}):</div>
          <div class="pix-code-box" id="pixCodeDisplay">${escapeHtml(codigoPix)}</div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px;">
            <button class="btn btn-primary btn-sm" id="btnCopyPix">Copiar Código PIX</button>
            <span style="font-size:0.82rem;color:var(--text-muted);">Chave: <b>${escapeHtml(state.config.pix_chave)}</b></span>
          </div>

          <details style="margin-bottom:12px;">
            <summary style="cursor:pointer;color:var(--choc-900);font-size:0.86rem;font-weight:700;">Mostrar QR Code PIX para ler com outro celular</summary>
            <div style="text-align:center;">
              <div class="qr-wrap" id="pixQrTarget"></div>
            </div>
          </details>

          <label class="checkbox-row">
            <input type="checkbox" id="chkPixPago" ${state.pixPago ? 'checked' : ''} />
            <span>Já confirmei os preços e realizei o PIX (vou anexar o comprovante)</span>
          </label>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <div class="card-title">3. Enviar Plano de Corte + Guia PNG para Orçamento no WhatsApp</div>
            <div class="card-subtitle">WhatsApp Principal: <b>(11) 95281-1775 — Embu Ferragens</b> · A imagem abaixo contém todas as chapas e o roteiro completo da serra.</div>
          </div>
          <span class="status-pill">Guia Grátis Pronto</span>
        </div>

        ${
          bloqueado
            ? `<button class="btn btn-cta" id="btnConfirmarPedido">Confirmar Pedido e Liberar Guia</button>`
            : `
            <div class="banner-info" style="margin-bottom:14px;">
              <b>Como a imagem do Guia vai junto no WhatsApp:</b><br>
              Ao clicar no botão verde abaixo, o site <b>baixa e copia automaticamente a imagem <code>guia_plano_de_corte_embu.png</code></b> e abre o WhatsApp da loja com toda a lista formatada. Na conversa, basta dar <b>Ctrl + V</b> (no PC) ou anexar pela <b>Galeria/Arquivos</b> (no celular).
            </div>

            <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;">
              <button class="btn btn-whatsapp" id="btnSendWhatsAppWithImage" style="flex:1 1 320px;">
                Enviar este Plano de Corte para Orçamento no WhatsApp
              </button>
              <button class="btn btn-primary" id="btnShareNativeMobile" style="display:none;flex:1 1 240px;">
                Compartilhar Imagem + Texto (Celular)
              </button>
            </div>

            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
              <button class="btn btn-secondary btn-sm" id="btnCopyGuiaImg">Copiar Imagem do Guia</button>
              <button class="btn btn-secondary btn-sm" id="btnDlGuiaImg">Baixar Guia Completo (PNG)</button>
              <span id="quickDownloadsCheckout" style="display:inline-flex;gap:8px;flex-wrap:wrap;"></span>
            </div>

            <details open>
              <summary style="cursor:pointer;color:var(--choc-900);font-size:0.9rem;font-weight:700;margin-bottom:8px;">Prévia da Imagem do Guia (Chapas + Roteiro da Serra)</summary>
              <canvas class="chapa-canvas" id="canvasGuiaCompleto"></canvas>
            </details>`
        }
      </div>`;

    window.EmbuPix.renderPixQr(document.getElementById('pixQrTarget'), codigoPix);

    const guiaCanvas = document.getElementById('canvasGuiaCompleto');
    if (guiaCanvas && !bloqueado) {
      gerarCanvasGuiaAtual(guiaCanvas);

      const btnShare = document.getElementById('btnShareNativeMobile');
      if (btnShare && typeof navigator.canShare === 'function') {
        try {
          const testFile = new File(['x'], 'guia.png', { type: 'image/png' });
          if (navigator.canShare({ files: [testFile] })) {
            btnShare.style.display = 'inline-flex';
          }
        } catch (_) {}
      }
    }

    document.getElementById('chkNome')?.addEventListener('input', (e) => {
      state.nomeCliente = e.target.value;
      if (guiaCanvas && !bloqueado) gerarCanvasGuiaAtual(guiaCanvas);
    });
    document.getElementById('chkLogistica')?.addEventListener('change', (e) => {
      state.logistica = e.target.value;
      renderCheckoutTab();
    });
    document.getElementById('chkEndereco')?.addEventListener('input', (e) => {
      state.enderecoEntrega = e.target.value;
    });
    document.getElementById('chkPixPago')?.addEventListener('change', (e) => {
      state.pixPago = e.target.checked;
    });
    document.querySelectorAll('.chk-hardware-item').forEach((chk) => {
      chk.addEventListener('change', () => {
        state.ferragensSelecionadas = Array.from(document.querySelectorAll('.chk-hardware-item:checked')).map(
          (el) => el.value
        );
      });
    });

    document.getElementById('btnCopyPix')?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(state.lastPixCode);
        toast('Código PIX Copia e Cola copiado.');
      } catch (_) {
        toast('Selecione e copie o código PIX acima.', true);
      }
    });
    document.getElementById('btnConfirmarPedido')?.addEventListener('click', () => {
      state.mapaLiberado = true;
      renderCheckoutTab();
    });

    document.getElementById('btnSendWhatsAppWithImage')?.addEventListener('click', async () => {
      const canvas = guiaCanvas || gerarCanvasGuiaAtual();
      gerarCanvasGuiaAtual(canvas);

      const copied = await copiarCanvasParaClipboard(canvas);
      downloadCanvasPng(canvas, 'guia_plano_de_corte_embu.png');

      const finAtual = calcularFinanceiro();
      logEvent('Disparo WhatsApp', {
        cliente: state.nomeCliente || 'Marceneiro Parceiro',
        material: r.material,
        chapas: r.chapas.length,
        aproveitamento: `${r.aprovGlobal.toFixed(1)}%`,
        totalPecas: r.totalPecas,
        valorTotal: finAtual.total,
      });

      track('cut_plan_whatsapp_send', {
        material: r.material,
        sheets: r.chapas.length,
        pieces: r.totalPecas,
        hardware_count: state.ferragensSelecionadas.length,
      });

      const zapUrl = buildWhatsAppUrl(finAtual);
      window.open(zapUrl, '_blank', 'noopener,noreferrer');

      if (copied) {
        toast('Guia copiado e baixado. No WhatsApp que abriu, dê Ctrl+V para colar a imagem do guia.');
      } else {
        toast('Guia baixado (guia_plano_de_corte_embu.png). Anexe a imagem na conversa do WhatsApp.');
      }
    });

    document.getElementById('btnShareNativeMobile')?.addEventListener('click', async () => {
      try {
        const canvas = guiaCanvas || gerarCanvasGuiaAtual();
        gerarCanvasGuiaAtual(canvas);
        const blob = await canvasToBlob(canvas);
        const file = new File([blob], 'guia_plano_de_corte_embu.png', { type: 'image/png' });
        const msg = buildWhatsAppMessage(calcularFinanceiro());
        track('cut_plan_whatsapp_send', { source: 'native_share_mobile' });
        await navigator.share({
          title: 'Guia do Plano de Corte — Embu Ferragens',
          text: msg,
          files: [file],
        });
        toast('Guia e mensagem compartilhados com sucesso.');
      } catch (err) {
        if (err && err.name !== 'AbortError') {
          toast('Não foi possível abrir o compartilhamento nativo. Use o botão verde do WhatsApp.', true);
        }
      }
    });

    document.getElementById('btnCopyGuiaImg')?.addEventListener('click', async () => {
      const canvas = guiaCanvas || gerarCanvasGuiaAtual();
      const ok = await copiarCanvasParaClipboard(canvas);
      if (ok) toast('Imagem do Guia copiada. Dê Ctrl+V no WhatsApp.');
      else toast('Seu navegador bloqueou cópia direta de imagem. Use "Baixar Guia Completo (PNG)".', true);
    });

    document.getElementById('btnDlGuiaImg')?.addEventListener('click', () => {
      const canvas = guiaCanvas || gerarCanvasGuiaAtual();
      downloadCanvasPng(canvas, 'guia_plano_de_corte_embu.png');
    });

    if (!bloqueado) {
      const dlWrap = document.getElementById('quickDownloadsCheckout');
      if (dlWrap) {
        r.chapas.forEach((ch, idx) => {
          const btn = document.createElement('button');
          btn.className = 'btn btn-secondary btn-sm';
          btn.textContent = `Baixar Chapa #${idx + 1}`;
          btn.addEventListener('click', () => {
            const tmp = document.createElement('canvas');
            window.EmbuSolver.renderChapaCanvas(tmp, ch, {
              chapaW: r.chapaW,
              chapaH: r.chapaH,
              refilo: r.refilo,
              kerf: r.kerf,
              chapaIdx: idx + 1,
              totalChapas: r.chapas.length,
              materialNome: r.material,
              retalhoMin: state.retalhoMin,
              cortes: r.cortesPorChapa[idx],
            });
            downloadCanvasPng(tmp, `plano_corte_embu_chapa_${idx + 1}.png`);
          });
          dlWrap.appendChild(btn);
        });
      }
    }
  }

  function buildWhatsAppMessage(fin) {
    if (!state.result || !fin) return '';
    const r = state.result;

    const logisticaTxt =
      state.logistica === 'balcao'
        ? 'Retirada no Balcão da Loja'
        : `Entrega pelo Motorista: ${state.enderecoEntrega || 'A informar'}`;
    const clienteTxt = (state.nomeCliente || '').trim() || 'Marceneiro Parceiro';

    const linhasPecas = state.pieces
      .map((p) => {
        const fitaStr = p.fita && p.fita !== 'Sem fita' ? ` [${p.fita}]` : '';
        return `• ${p.nome}: ${p.comprimento_mm} x ${p.largura_mm} mm (${p.quantidade}x)${fitaStr}`;
      })
      .join('\n');

    const linhasCortes = r.chapas
      .map((_, idx) => {
        const cortes = r.cortesPorChapa[idx];
        const c1 = cortes.filter((c) => c.estagio === 1);
        const c2 = cortes.filter((c) => c.estagio === 2);
        return [
          `\n*CHAPA #${idx + 1} (${r.chapaW}x${r.chapaH} mm):*`,
          '_[Estágio 1: Tiras Longitudinais]_',
          ...c1.map((c) => `  Passo ${c.ordem}: Corte horizontal em Y = ${c.y1} mm`),
          '_[Estágio 2: Destopos nas Tiras]_',
          ...c2.map((c) => `  Passo ${c.ordem}: Destopo em X = ${c.x1} mm`),
        ].join('\n');
      })
      .join('\n');

    const blocoFerragens =
      state.ferragensSelecionadas.length > 0
        ? `\n\n*FERRAGENS E INSUMOS PARA INCLUIR NO ORÇAMENTO:*\n${state.ferragensSelecionadas
            .map((item) => `• ${item}`)
            .join('\n')}`
        : '';

    const statusPix = state.pixPago
      ? '*COMPROVANTE PIX:* Pago via Pix e anexado nesta conversa.'
      : '*CONFIRMAÇÃO DE PREÇOS:* Aguardando confirmação dos valores finais pela loja para pagamento.';

    const attrTag =
      typeof window.embuGetAttributionTag === 'function' ? window.embuGetAttributionTag() : '[COD: SITE-EMBU]';

    return (
      `*NOVO PEDIDO DE CORTE — EMBU FERRAGENS ${attrTag}*\n\n` +
      `*Cliente / Marcenaria:* ${clienteTxt}\n` +
      `*Material:* ${r.material} (${fin.qtdChapas} chapa(s))\n` +
      `*Total de Peças:* ${r.totalPecas} peças cortadas (${r.aprovGlobal.toFixed(1)}% aproveitamento)\n` +
      `*Logística:* ${logisticaTxt}\n\n` +
      `*MEDIDAS DAS PEÇAS:*\n${linhasPecas}` +
      `${blocoFerragens}\n\n` +
      `*ORDEM DE CORTE (${state.config.seccionadora_modelo.toUpperCase()}):*${linhasCortes}\n\n` +
      `*VALORES ESTIMADOS (SUJEITOS À CONFIRMAÇÃO):*\n` +
      `• MDF (${fin.qtdChapas}x ${r.material}): ${brl(fin.valorMdf)}\n` +
      `${fin.zapCorte}\n` +
      `• Fita de Borda 0.40mm (${r.fitaMetros.toFixed(1)} m): ${brl(fin.valorFita)}\n` +
      `• Frete: ${brl(fin.valorFrete)}\n` +
      `*TOTAL ESTIMADO: ${brl(fin.total)}*\n` +
      `_Os preços devem ser confirmados no atendimento da loja antes do pagamento._\n\n` +
      `${statusPix}\n\n` +
      `*GUIA DO PLANO DE CORTE:* Segue em anexo a imagem com o desenho das chapas e o roteiro de corte para a serra.`
    );
  }

  function buildWhatsAppUrl(fin) {
    if (!state.result || !fin) return '#';
    let fone = String(state.config.whatsapp_loja || '5511952811775').replace(/\D/g, '');
    if (!fone.startsWith('55')) fone = '55' + fone;
    return `https://wa.me/${fone}?text=${encodeURIComponent(buildWhatsAppMessage(fin))}`;
  }

  // =========================================================
  // EXTRAÇÃO IA (CLOUDFLARE PAGES FUNCTION /api/gemini)
  // =========================================================

  async function chamarGeminiEdge(payload) {
    const resp = await fetch('/api/gemini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || `Erro HTTP ${resp.status}`);
    }
    return data;
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const b64 = res.includes(',') ? res.split(',')[1] : res;
        resolve({ base64: b64, mimeType: file.type || 'image/jpeg' });
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function aplicarExtracaoIa(data) {
    const materiais = data.materiais || [];
    if (!materiais.length) {
      toast('Nenhuma peça identificada pela leitura automática.', true);
      return;
    }
    const novas = [];
    let idx = 1;
    for (const mat of materiais) {
      for (const p of mat.pecas || []) {
        let fita = 'Sem fita';
        if (p.fita_sup && p.fita_inf && p.fita_esq && p.fita_dir) fita = '4 Lados';
        else if (p.fita_sup && p.fita_inf) fita = '2 Comprimentos';
        else if (p.fita_sup || p.fita_inf || p.fita_esq || p.fita_dir) fita = '1 Comprimento';

        novas.push({
          id: p.id || `P${idx++}`,
          nome: p.nome || `Peça ${p.comprimento_mm}x${p.largura_mm}`,
          comprimento_mm: Math.round(Number(p.comprimento_mm) || 0),
          largura_mm: Math.round(Number(p.largura_mm) || 0),
          quantidade: Math.max(1, Math.round(Number(p.quantidade) || 1)),
          fita,
        });
      }
    }
    if (novas.length > 0) {
      state.pieces = novas;
      renderPiecesTable();
      toast(`${novas.length} modelos de peças extraídos com sucesso.`);
    }
  }

  // =========================================================
  // PAINEL ADMIN (MODAL)
  // =========================================================

  function openAdminModal() {
    document.getElementById('adminModal').classList.add('open');
    renderAdminBody();
  }

  function closeAdminModal() {
    document.getElementById('adminModal').classList.remove('open');
  }

  function renderAdminBody() {
    const body = document.getElementById('adminModalBody');
    if (!body) return;

    if (!state.isAdmin) {
      body.innerHTML = `
        <div class="field">
          <label>Senha do Administrador da Loja</label>
          <input type="password" id="adminPassInput" placeholder="Digite a senha do painel..." />
        </div>
        <button class="btn btn-primary" id="btnAdminLogin">Entrar no Painel Admin</button>`;
      document.getElementById('btnAdminLogin').addEventListener('click', () => {
        const val = document.getElementById('adminPassInput').value.trim();
        if (val === state.config.admin_senha_hash) {
          state.isAdmin = true;
          toast('Acesso Administrador liberado.');
          renderAdminBody();
          if (state.activeTab === 'mapa') renderMapaTab();
          if (state.activeTab === 'roteiro') renderRoteiroTab();
          if (state.activeTab === 'checkout') renderCheckoutTab();
        } else {
          toast('Senha incorreta.', true);
        }
      });
      return;
    }

    const c = state.config;
    const logs = getLogs();
    body.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
        <span class="status-pill">Modo Admin Ativo (Mapas sempre liberados)</span>
        <button class="btn btn-danger btn-sm" id="btnAdminLogout">Sair</button>
      </div>

      <div class="grid-3">
        <div class="field"><label>Branco TX 15mm (R$)</label><input type="number" step="0.5" id="admP15" value="${c.precos_mdf_chapa['MDF Branco TX 15mm']}" /></div>
        <div class="field"><label>Branco TX 18mm (R$)</label><input type="number" step="0.5" id="admP18" value="${c.precos_mdf_chapa['MDF Branco TX 18mm']}" /></div>
        <div class="field"><label>Branco TX 6mm (R$)</label><input type="number" step="0.5" id="admP6" value="${c.precos_mdf_chapa['MDF Branco TX 6mm (Fundo)']}" /></div>
      </div>

      <div class="grid-3">
        <div class="field">
          <label>Cobrança do Corte</label>
          <select id="admModoCorte">
            <option value="por_corte" ${c.modo_cobranca_corte === 'por_corte' ? 'selected' : ''}>Por passada de serra</option>
            <option value="por_chapa" ${c.modo_cobranca_corte === 'por_chapa' ? 'selected' : ''}>Valor fixo por chapa</option>
          </select>
        </div>
        <div class="field"><label>Valor por Corte (R$)</label><input type="number" step="0.5" id="admPrecoCorte" value="${c.preco_por_corte}" /></div>
        <div class="field"><label>Fita de Borda / metro (R$)</label><input type="number" step="0.5" id="admPrecoFita" value="${c.preco_fita_metro}" /></div>
      </div>

      <div class="grid-3">
        <div class="field"><label>Frete Motorista (R$)</label><input type="number" step="1" id="admFrete" value="${c.frete_motorista_padrao}" /></div>
        <div class="field"><label>WhatsApp Oficial (com 55)</label><input type="text" id="admZap" value="${escapeHtml(c.whatsapp_loja)}" /></div>
        <div class="field"><label>Chave PIX Oficial</label><input type="text" id="admPix" value="${escapeHtml(c.pix_chave)}" /></div>
      </div>

      <label class="checkbox-row" style="margin-bottom:14px;">
        <input type="checkbox" id="admProteger" ${c.proteger_motor_antes_whatsapp ? 'checked' : ''} />
        <span>Bloquear mapas de corte até o cliente confirmar envio no WhatsApp</span>
      </label>

      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:20px;">
        <button class="btn btn-primary" id="btnAdminSave">Salvar Configurações</button>
        <button class="btn btn-secondary" id="btnAdminReset">Restaurar Padrão da Loja</button>
      </div>

      <div style="border-top:1px solid var(--border);padding-top:14px;">
        <div class="card-title" style="margin-bottom:8px;">Últimas Simulações e Pedidos (${logs.length})</div>
        <div class="table-wrap" style="max-height:200px;overflow-y:auto;">
          <table class="pieces-table">
            <thead><tr><th>Data</th><th>Evento</th><th>Cliente</th><th>Chapas</th><th>Total</th></tr></thead>
            <tbody>
              ${
                logs.length === 0
                  ? `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);">Nenhum registro ainda neste navegador.</td></tr>`
                  : logs
                      .slice(0, 20)
                      .map(
                        (l) =>
                          `<tr><td>${escapeHtml(l.data)}</td><td>${escapeHtml(l.tipo)}</td><td>${escapeHtml(l.cliente)}</td><td>${l.chapas || '-'}</td><td>${brl(l.valorTotal)}</td></tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
      </div>`;

    document.getElementById('btnAdminLogout').addEventListener('click', () => {
      state.isAdmin = false;
      toast('Saiu do modo Admin.');
      renderAdminBody();
    });

    document.getElementById('btnAdminSave').addEventListener('click', () => {
      state.config.precos_mdf_chapa['MDF Branco TX 15mm'] = parseFloat(document.getElementById('admP15').value) || 238;
      state.config.precos_mdf_chapa['MDF Branco TX 18mm'] = parseFloat(document.getElementById('admP18').value) || 310;
      state.config.precos_mdf_chapa['MDF Branco TX 6mm (Fundo)'] = parseFloat(document.getElementById('admP6').value) || 190;
      state.config.modo_cobranca_corte = document.getElementById('admModoCorte').value;
      state.config.preco_por_corte = parseFloat(document.getElementById('admPrecoCorte').value) || 4;
      state.config.preco_fita_metro = parseFloat(document.getElementById('admPrecoFita').value) || 4;
      state.config.frete_motorista_padrao = parseFloat(document.getElementById('admFrete').value) || 30;
      state.config.whatsapp_loja = document.getElementById('admZap').value.trim();
      state.config.pix_chave = document.getElementById('admPix').value.trim();
      state.config.proteger_motor_antes_whatsapp = document.getElementById('admProteger').checked;
      saveConfig();
      populateMaterials();
      renderResultBanner();
      toast('Configurações salvas.');
      closeAdminModal();
    });

    document.getElementById('btnAdminReset').addEventListener('click', () => {
      state.config = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
      saveConfig();
      populateMaterials();
      renderAdminBody();
      toast('Valores padrão da Embu Ferragens restaurados.');
    });
  }

  // =========================================================
  // INICIALIZAÇÃO E LISTENERS
  // =========================================================

  function init() {
    populateMaterials();
    renderPiecesTable();
    switchInputMode('manual');

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll('.mode-pill').forEach((btn) => {
      btn.addEventListener('click', () => switchInputMode(btn.dataset.mode));
    });

    document.getElementById('presetChapa')?.addEventListener('change', (e) => {
      const val = e.target.value;
      const customWrap = document.getElementById('customChapaWrap');
      if (val === '2750x1850') {
        state.chapaW = 2750;
        state.chapaH = 1850;
        customWrap.style.display = 'none';
      } else if (val === '2750x1830') {
        state.chapaW = 2750;
        state.chapaH = 1830;
        customWrap.style.display = 'none';
      } else {
        customWrap.style.display = 'grid';
      }
    });
    document.getElementById('inputChapaW')?.addEventListener('change', (e) => (state.chapaW = Number(e.target.value) || 2750));
    document.getElementById('inputChapaH')?.addEventListener('change', (e) => (state.chapaH = Number(e.target.value) || 1850));
    document.getElementById('inputKerf')?.addEventListener('change', (e) => (state.kerf = Number(e.target.value) || 4));
    document.getElementById('inputRefilo')?.addEventListener('change', (e) => (state.refilo = Number(e.target.value) || 0));
    document.getElementById('inputRetalho')?.addEventListener('change', (e) => (state.retalhoMin = Number(e.target.value) || 150));
    document.getElementById('chkRotacao')?.addEventListener('change', (e) => (state.allowRotation = e.target.checked));

    document.getElementById('selectMaterial')?.addEventListener('change', (e) => {
      state.material = e.target.value;
    });

    document.getElementById('btnAddPiece')?.addEventListener('click', () => {
      const nome = document.getElementById('qaNome').value.trim() || `Peça ${state.pieces.length + 1}`;
      const comp = Math.round(Number(document.getElementById('qaComp').value));
      const larg = Math.round(Number(document.getElementById('qaLarg').value));
      const qtd = Math.max(1, Math.round(Number(document.getElementById('qaQtd').value) || 1));
      const fita = document.getElementById('qaFita').value;

      if (!comp || !larg || comp < 20 || larg < 20) {
        toast('Informe comprimento e largura válidos (em mm).', true);
        return;
      }
      state.pieces.push({ id: `P${state.pieces.length + 1}`, nome, comprimento_mm: comp, largura_mm: larg, quantidade: qtd, fita });
      document.getElementById('qaNome').value = '';
      renderPiecesTable();
      toast(`"${nome}" (${comp}×${larg} mm) adicionada à lista.`);
    });

    document.getElementById('piecesTbody')?.addEventListener('input', (e) => {
      const idx = e.target.dataset.idx;
      const field = e.target.dataset.field;
      if (idx === undefined || !field) return;
      const i = Number(idx);
      if (!state.pieces[i]) return;
      if (field === 'comprimento_mm' || field === 'largura_mm' || field === 'quantidade') {
        state.pieces[i][field] = Number(e.target.value) || 0;
      } else {
        state.pieces[i][field] = e.target.value;
      }
      const totalUn = state.pieces.reduce((s, p) => s + (Number(p.quantidade) || 0), 0);
      const areaLiquida =
        state.pieces.reduce(
          (s, p) => s + (Number(p.comprimento_mm) || 0) * (Number(p.largura_mm) || 0) * (Number(p.quantidade) || 0),
          0
        ) / 1_000_000;
      document.getElementById('piecesSummary').innerHTML = `<b>${totalUn}</b> peças (${state.pieces.length} modelos) &nbsp;|&nbsp; Área líquida: <b>${areaLiquida.toFixed(2)} m²</b>`;
    });

    document.getElementById('piecesTbody')?.addEventListener('click', (e) => {
      const del = e.target.dataset.del;
      if (del !== undefined) {
        state.pieces.splice(Number(del), 1);
        renderPiecesTable();
      }
    });

    document.getElementById('btnLimparLista')?.addEventListener('click', () => {
      state.pieces = [];
      state.result = null;
      renderPiecesTable();
      renderResultBanner();
      toast('Lista limpa.');
    });

    document.getElementById('btnCarregarExemplo')?.addEventListener('click', () => {
      state.pieces = DEFAULT_PIECES.map((p) => ({ ...p }));
      renderPiecesTable();
      toast('Exemplo de armário carregado.');
    });

    document.getElementById('btnParseTextoLocal')?.addEventListener('click', () => {
      const txt = document.getElementById('txtWhatsApp').value.trim();
      if (!txt) {
        toast('Cole uma lista de medidas primeiro.', true);
        return;
      }
      const extraidas = window.EmbuSolver.parseTextoLocal(txt);
      if (!extraidas.length) {
        toast('Não encontrei medidas no padrão AxB (ex: 2- 185x50). Tente usar a leitura inteligente.', true);
        return;
      }
      state.pieces = extraidas;
      renderPiecesTable();
      toast(`${extraidas.length} modelos lidos instantaneamente.`);
    });

    document.getElementById('btnParseTextoIa')?.addEventListener('click', async (e) => {
      const txt = document.getElementById('txtWhatsApp').value.trim();
      if (!txt) {
        toast('Cole a mensagem com as medidas primeiro.', true);
        return;
      }
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Analisando texto...';
      try {
        const res = await chamarGeminiEdge({ mode: 'extract', texto: txt });
        aplicarExtracaoIa(res);
      } catch (err) {
        const local = window.EmbuSolver.parseTextoLocal(txt);
        if (local.length > 0) {
          state.pieces = local;
          renderPiecesTable();
          toast(`Lido pelo modo rápido (${local.length} peças).`);
        } else {
          toast(`Não foi possível ler automaticamente: ${err.message}`, true);
        }
      } finally {
        btn.disabled = false;
        btn.textContent = 'Ler com Inteligência Artificial';
      }
    });

    document.getElementById('btnParseFotoIa')?.addEventListener('click', async (e) => {
      const input = document.getElementById('inputFotoLista');
      const file = input?.files?.[0];
      if (!file) {
        toast('Selecione ou tire uma foto da lista primeiro.', true);
        return;
      }
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Lendo foto...';
      try {
        const img = await fileToBase64(file);
        const res = await chamarGeminiEdge({ mode: 'extract', imageBase64: img.base64, mimeType: img.mimeType });
        aplicarExtracaoIa(res);
      } catch (err) {
        toast(`Erro ao ler foto: ${err.message}`, true);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Ler Foto da Lista';
      }
    });

    document.getElementById('btnAnalisarMovelIa')?.addEventListener('click', async (e) => {
      const input = document.getElementById('inputFotoMovel');
      const file = input?.files?.[0];
      if (!file) {
        toast('Selecione a foto de um móvel primeiro.', true);
        return;
      }
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Identificando móvel...';
      try {
        const img = await fileToBase64(file);
        const diag = await chamarGeminiEdge({ mode: 'furniture', imageBase64: img.base64, mimeType: img.mimeType });
        if (diag.portas_detectadas !== undefined) document.getElementById('movPortas').value = diag.portas_detectadas;
        if (diag.gavetas_detectadas !== undefined) document.getElementById('movGavetas').value = diag.gavetas_detectadas;
        if (diag.prateleiras_detectadas !== undefined) document.getElementById('movPrats').value = diag.prateleiras_detectadas;
        if (diag.altura_rodape_sugerida_mm !== undefined) document.getElementById('movRodape').value = diag.altura_rodape_sugerida_mm;
        const infoEl = document.getElementById('movelDiagnostico');
        infoEl.style.display = 'block';
        infoEl.innerHTML = `<b>Móvel identificado:</b> ${escapeHtml(diag.tipo_movel || 'Móvel')} — ${escapeHtml(diag.descricao_visual || '')}. Revise as medidas abaixo e clique em <b>Gerar Lista de Peças do Móvel</b>.`;
        toast('Estrutura do móvel detectada.');
      } catch (err) {
        toast(`Erro na análise da foto: ${err.message}`, true);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Analisar Foto do Móvel';
      }
    });

    document.getElementById('btnExplodirMovel')?.addEventListener('click', () => {
      const pecas = window.EmbuSolver.explodirMovelParametrico({
        larguraTotalMm: Number(document.getElementById('movLargura').value) || 1200,
        alturaTotalMm: Number(document.getElementById('movAltura').value) || 850,
        profundidadeTotalMm: Number(document.getElementById('movProf').value) || 550,
        espessuraMdfMm: Number(document.getElementById('movEsp').value) || 15,
        qtdPortas: Number(document.getElementById('movPortas').value) || 0,
        qtdGavetas: Number(document.getElementById('movGavetas').value) || 0,
        qtdPrateleiras: Number(document.getElementById('movPrats').value) || 0,
        alturaRodapeMm: Number(document.getElementById('movRodape').value) || 0,
        temFundo: document.getElementById('movFundo').checked,
      });
      state.pieces = pecas;
      renderPiecesTable();
      toast(`Lista gerada com ${pecas.length} conjuntos de peças e folgas reais de montagem.`);
    });

    document.getElementById('btnOtimizar')?.addEventListener('click', executarOtimizacao);

    document.getElementById('btnOpenAdmin')?.addEventListener('click', openAdminModal);
    document.getElementById('btnCloseAdmin')?.addEventListener('click', closeAdminModal);
    document.getElementById('adminModal')?.addEventListener('click', (e) => {
      if (e.target.id === 'adminModal') closeAdminModal();
    });

    // Fullscreen Viewer Events (Paginação, Zoom, Teclado e Swipe no Celular)
    document.getElementById('fsClose')?.addEventListener('click', closeFullscreenViewer);
    document.getElementById('fsPrev')?.addEventListener('click', () => {
      if (fsState.page > 0) {
        fsState.page -= 1;
        fsState.zoom = 1;
        renderFullscreenPage();
      }
    });
    document.getElementById('fsNext')?.addEventListener('click', () => {
      if (state.result && fsState.page < state.result.chapas.length - 1) {
        fsState.page += 1;
        fsState.zoom = 1;
        renderFullscreenPage();
      }
    });
    document.getElementById('fsPageDots')?.addEventListener('click', (e) => {
      const p = e.target.dataset?.fsPage;
      if (p !== undefined) {
        fsState.page = Number(p);
        fsState.zoom = 1;
        renderFullscreenPage();
      }
    });
    document.getElementById('fsZoomIn')?.addEventListener('click', () => {
      fsState.zoom = Math.min(2.6, +(fsState.zoom + 0.35).toFixed(2));
      applyFullscreenZoom();
    });
    document.getElementById('fsZoomOut')?.addEventListener('click', () => {
      fsState.zoom = Math.max(1, +(fsState.zoom - 0.35).toFixed(2));
      applyFullscreenZoom();
    });
    document.getElementById('fsZoomFit')?.addEventListener('click', () => {
      fsState.zoom = 1;
      applyFullscreenZoom();
    });
    document.getElementById('fsToggleGuide')?.addEventListener('click', () => {
      fsState.showGuide = !fsState.showGuide;
      renderFullscreenPage();
    });
    document.getElementById('fsDlSheet')?.addEventListener('click', () => {
      const canvas = document.getElementById('fsCanvas');
      downloadCanvasPng(canvas, `plano_corte_embu_chapa_${fsState.page + 1}.png`);
    });
    document.getElementById('fsDlAll')?.addEventListener('click', () => {
      const tmp = gerarCanvasGuiaAtual();
      downloadCanvasPng(tmp, 'guia_plano_de_corte_embu.png');
    });

    const fsStage = document.getElementById('fsStage');
    fsStage?.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length === 1) {
          fsState.touchStartX = e.touches[0].clientX;
          fsState.touchStartY = e.touches[0].clientY;
        }
      },
      { passive: true }
    );
    fsStage?.addEventListener(
      'touchend',
      (e) => {
        if (!fsState.open || fsState.zoom > 1.05 || !e.changedTouches.length || !state.result) return;
        const dx = e.changedTouches[0].clientX - fsState.touchStartX;
        const dy = e.changedTouches[0].clientY - fsState.touchStartY;
        if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          if (dx < 0 && fsState.page < state.result.chapas.length - 1) {
            fsState.page += 1;
            renderFullscreenPage();
          } else if (dx > 0 && fsState.page > 0) {
            fsState.page -= 1;
            renderFullscreenPage();
          }
        }
      },
      { passive: true }
    );

    document.addEventListener('keydown', (e) => {
      if (!fsState.open) return;
      if (e.key === 'Escape') closeFullscreenViewer();
      else if (e.key === 'ArrowRight' && state.result && fsState.page < state.result.chapas.length - 1) {
        fsState.page += 1;
        fsState.zoom = 1;
        renderFullscreenPage();
      } else if (e.key === 'ArrowLeft' && fsState.page > 0) {
        fsState.page -= 1;
        fsState.zoom = 1;
        renderFullscreenPage();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
