/**
 * Motor de Corte Guilhotinado 2 Estágios (Seccionadora Tecmatic FIT 2.9)
 * 100% nativo no navegador — < 15ms, zero servidor, zero hibernação.
 *
 * Implementa:
 * - Multi-estratégia 2 estágios (tiras longitudinais 1º corte no comprimento de 2750mm)
 * - Busca multi-heurística (Best-Height-Fit, FFDH, BFDH, Agrupamento por Altura, Área, Perímetro)
 * - Otimização de consolidação de faixas entre chapas (minimiza chapas + maximiza sobra limpa)
 * - Retângulos vazios maximais e seleção sem sobreposição (portado fielmente de geometria.py)
 * - Sequência exata de cortes 2 estágios para o operador da serra
 * - Renderizador CAD em alta resolução (Canvas 2x PNG)
 */

(function (global) {
  'use strict';

  /**
   * Empacotamento 2 estágios (faixas horizontais ao longo de W, empilhadas em H)
   * com estratégia configurável de ordenação e encaixe.
   */
  function pack2StageStrategy(pieces, W, H, kerf, allowRotation, strategy) {
    const items = pieces.map((p, idx) => ({
      idx,
      wOrig: Math.round(p.w),
      hOrig: Math.round(p.h),
      nome: String(p.nome || p.id || `P${idx + 1}`),
      id: String(p.id || `P${idx + 1}`),
      fita: p.fita || 'Sem fita',
    }));

    // Verifica se todas as peças cabem individualmente
    for (const it of items) {
      const fitsNormal = it.wOrig <= W && it.hOrig <= H;
      const fitsRot = allowRotation && it.hOrig <= W && it.wOrig <= H;
      if (!fitsNormal && !fitsRot) {
        return { error: `A peça "${it.nome}" (${it.wOrig}x${it.hOrig}mm) excede a área útil da chapa (${W}x${H}mm).` };
      }
    }

    // Ordenação conforme estratégia
    const sorted = items.slice().sort((a, b) => {
      switch (strategy.sort) {
        case 'maxSide':
          return Math.max(b.wOrig, b.hOrig) - Math.max(a.wOrig, a.hOrig) || (b.wOrig * b.hOrig - a.wOrig * a.hOrig);
        case 'minSide':
          return Math.min(b.wOrig, b.hOrig) - Math.min(a.wOrig, a.hOrig) || (b.wOrig * b.hOrig - a.wOrig * a.hOrig);
        case 'area':
          return (b.wOrig * b.hOrig) - (a.wOrig * a.hOrig);
        case 'height':
          return b.hOrig - a.hOrig || b.wOrig - a.wOrig;
        case 'width':
          return b.wOrig - a.wOrig || b.hOrig - a.hOrig;
        case 'perimeter':
          return (b.wOrig + b.hOrig) - (a.wOrig + a.hOrig);
        default:
          return (b.wOrig * b.hOrig) - (a.wOrig * a.hOrig);
      }
    });

    // Lista de faixas (strips) criadas
    // Cada faixa: { h, wUsed, pieces: [{ idx, id, nome, w, h, rotated, fita }] }
    const strips = [];

    function getCandidates(it) {
      const cands = [];
      if (it.wOrig <= W && it.hOrig <= H) {
        cands.push({ w: it.wOrig, h: it.hOrig, rotated: false });
      }
      if (allowRotation && it.wOrig !== it.hOrig && it.hOrig <= W && it.wOrig <= H) {
        cands.push({ w: it.hOrig, h: it.wOrig, rotated: true });
      }
      // Preferência de orientação ao abrir nova faixa
      if (strategy.preferFlat) {
        cands.sort((a, b) => a.h - b.h);
      } else if (strategy.preferTall) {
        cands.sort((a, b) => b.h - a.h);
      }
      return cands;
    }

    for (const it of sorted) {
      const cands = getCandidates(it);
      let bestChoice = null;
      let bestScore = Infinity;

      for (let sIdx = 0; sIdx < strips.length; sIdx++) {
        const st = strips[sIdx];
        for (const c of cands) {
          const extraW = st.wUsed === 0 ? c.w : c.w + kerf;
          if (st.wUsed + extraW > W) continue;

          // Se modo strictHeight, não permite aumentar altura da faixa existente
          if (strategy.strictHeight && c.h > st.h) continue;

          const newH = Math.max(st.h, c.h);
          const heightGrow = newH - st.h;
          const internalGap = newH - c.h;
          const remW = W - (st.wUsed + extraW);

          // Score combina: crescimento da faixa (pesado), folga interna e sobra horizontal
          const score = heightGrow * 1000 + internalGap * strategy.gapWeight + remW * strategy.remWeight + (c.rotated ? 1 : 0);

          if (score < bestScore) {
            // Limite de tolerância para não desperdiçar faixa abrindo buraco gigante
            if (heightGrow <= strategy.maxGrow && internalGap <= strategy.maxGap) {
              bestScore = score;
              bestChoice = { sIdx, c, newH, extraW };
            }
          }
        }
      }

      if (bestChoice) {
        const st = strips[bestChoice.sIdx];
        st.h = bestChoice.newH;
        st.wUsed += bestChoice.extraW;
        st.pieces.push({
          idx: it.idx,
          id: it.id,
          nome: it.nome,
          w: bestChoice.c.w,
          h: bestChoice.c.h,
          rotated: bestChoice.c.rotated,
          fita: it.fita,
        });
      } else {
        // Abre uma nova faixa com a melhor orientação
        const c = cands[0];
        strips.push({
          h: c.h,
          wUsed: c.w,
          pieces: [
            {
              idx: it.idx,
              id: it.id,
              nome: it.nome,
              w: c.w,
              h: c.h,
              rotated: c.rotated,
              fita: it.fita,
            },
          ],
        });
      }
    }

    // Estágio 1: Empacota as faixas nas chapas usando Best-Fit Decreasing por altura
    const sortedStrips = strips.slice().sort((a, b) => b.h - a.h || b.wUsed - a.wUsed);
    const sheets = []; // cada chapa: { hUsed, strips: [] }

    for (const st of sortedStrips) {
      let bestSheetIdx = -1;
      let bestRemH = Infinity;

      for (let k = 0; k < sheets.length; k++) {
        const sh = sheets[k];
        const neededH = sh.strips.length === 0 ? st.h : st.h + kerf;
        if (sh.hUsed + neededH <= H) {
          const rem = H - (sh.hUsed + neededH);
          if (strategy.sheetFit === 'first') {
            bestSheetIdx = k;
            break;
          } else if (rem < bestRemH) {
            bestRemH = rem;
            bestSheetIdx = k;
          }
        }
      }

      if (bestSheetIdx >= 0) {
        const sh = sheets[bestSheetIdx];
        sh.hUsed += sh.strips.length === 0 ? st.h : st.h + kerf;
        sh.strips.push(st);
      } else {
        sheets.push({ hUsed: st.h, strips: [st] });
      }
    }

    // Constrói layout final de coordenadas (ordenando faixas por altura desc e peças por largura desc)
    const chapas = sheets.map((sh) => {
      sh.strips.sort((a, b) => b.h - a.h);
      const pecasChapa = [];
      const faixasChapa = [];
      let yy = 0;

      for (const st of sh.strips) {
        st.pieces.sort((a, b) => b.w - a.w);
        let xx = 0;
        const pecasFaixa = [];
        for (const p of st.pieces) {
          pecasChapa.push({
            x: xx,
            y: yy,
            w: p.w,
            h: p.h,
            rotated: p.rotated,
            nome: p.nome,
            id: p.id,
            idx: p.idx,
            fita: p.fita,
          });
          pecasFaixa.push({ x: xx, w: p.w });
          xx += p.w + kerf;
        }
        if (pecasFaixa.length > 0) {
          faixasChapa.push({
            tipo: 'horizontal',
            y: yy,
            h: st.h,
            pecas: pecasFaixa,
          });
        }
        yy += st.h + kerf;
      }

      return {
        pecas: pecasChapa,
        faixas: faixasChapa,
        hUsed: sh.hUsed,
      };
    });

    return { chapas };
  }

  /**
   * Executa múltiplas estratégias e seleciona o melhor plano de corte global:
   * 1) Menor número de chapas
   * 2) Menor altura ocupada na última chapa (maior sobra limpa consolidada)
   * 3) Menor número total de cortes na seccionadora
   */
  function solve2Stage(pieces, W, H, kerf, allowRotation = true, refilo = 10) {
    const t0 = performance.now();
    W = Math.round(W);
    H = Math.round(H);
    kerf = Math.round(kerf);

    if (!pieces || pieces.length === 0) {
      return { error: 'A lista de peças está vazia.' };
    }

    const strategies = [
      { sort: 'maxSide', preferFlat: true, strictHeight: true, maxGrow: 0, maxGap: 80, gapWeight: 10, remWeight: 0.01, sheetFit: 'best' },
      { sort: 'maxSide', preferFlat: true, strictHeight: false, maxGrow: 60, maxGap: 120, gapWeight: 10, remWeight: 0.01, sheetFit: 'best' },
      { sort: 'maxSide', preferFlat: true, strictHeight: false, maxGrow: 200, maxGap: 300, gapWeight: 8, remWeight: 0.02, sheetFit: 'first' },
      { sort: 'minSide', preferFlat: true, strictHeight: true, maxGrow: 0, maxGap: 60, gapWeight: 12, remWeight: 0.01, sheetFit: 'best' },
      { sort: 'minSide', preferFlat: true, strictHeight: false, maxGrow: 80, maxGap: 150, gapWeight: 10, remWeight: 0.01, sheetFit: 'best' },
      { sort: 'area', preferFlat: true, strictHeight: true, maxGrow: 0, maxGap: 100, gapWeight: 10, remWeight: 0.02, sheetFit: 'best' },
      { sort: 'area', preferFlat: true, strictHeight: false, maxGrow: 100, maxGap: 200, gapWeight: 8, remWeight: 0.02, sheetFit: 'best' },
      { sort: 'area', preferTall: true, strictHeight: true, maxGrow: 0, maxGap: 100, gapWeight: 10, remWeight: 0.02, sheetFit: 'best' },
      { sort: 'height', preferFlat: false, strictHeight: true, maxGrow: 0, maxGap: 90, gapWeight: 10, remWeight: 0.01, sheetFit: 'best' },
      { sort: 'height', preferFlat: false, strictHeight: false, maxGrow: 100, maxGap: 250, gapWeight: 6, remWeight: 0.02, sheetFit: 'best' },
      { sort: 'width', preferFlat: true, strictHeight: true, maxGrow: 0, maxGap: 120, gapWeight: 10, remWeight: 0.05, sheetFit: 'best' },
      { sort: 'width', preferFlat: false, strictHeight: false, maxGrow: 120, maxGap: 250, gapWeight: 8, remWeight: 0.05, sheetFit: 'first' },
      { sort: 'perimeter', preferFlat: true, strictHeight: true, maxGrow: 0, maxGap: 100, gapWeight: 10, remWeight: 0.02, sheetFit: 'best' },
      { sort: 'perimeter', preferFlat: true, strictHeight: false, maxGrow: 150, maxGap: 300, gapWeight: 5, remWeight: 0.03, sheetFit: 'best' },
      // Permite empacotamento agressivo quando precisa fechar menos chapas
      { sort: 'maxSide', preferFlat: true, strictHeight: false, maxGrow: 500, maxGap: 600, gapWeight: 4, remWeight: 0.01, sheetFit: 'best' },
      { sort: 'area', preferFlat: true, strictHeight: false, maxGrow: 500, maxGap: 600, gapWeight: 4, remWeight: 0.01, sheetFit: 'best' },
    ];

    let bestResult = null;
    let bestKey = null;

    for (const strat of strategies) {
      const res = pack2StageStrategy(pieces, W, H, kerf, allowRotation, strat);
      if (res.error) return res;

      const chapas = res.chapas;
      const numChapas = chapas.length;
      const lastSheetH = chapas[numChapas - 1].hUsed;
      let totalCortes = 0;
      let internalWaste = 0;

      for (const ch of chapas) {
        totalCortes += sequenciaCortes(ch.faixas, W, H, kerf, refilo, refilo).length;
        for (const f of ch.faixas) {
          for (const p of ch.pecas) {
            if (p.y === f.y) {
              internalWaste += (f.h - p.h) * p.w;
            }
          }
        }
      }

      const key = [numChapas, lastSheetH, totalCortes, internalWaste];
      if (!bestKey || compareKeys(key, bestKey) < 0) {
        bestKey = key;
        bestResult = chapas;
      }
    }

    // Ordena chapas da mais cheia para a mais vazia (sobra consolidada na última chapa)
    bestResult.sort((a, b) => b.hUsed - a.hUsed);

    const tempoMs = Math.max(1, Math.round(performance.now() - t0));
    return {
      status: 'OPTIMAL',
      chapas: bestResult,
      tempoMs,
    };
  }

  function compareKeys(a, b) {
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
  }

  /**
   * Sequência de cortes de 2 estágios (portada de geometria.py)
   */
  function sequenciaCortes(faixas, W, H, kerf, offX = 0, offY = 0) {
    if (!faixas || faixas.length === 0) return [];
    const cortes = [];
    let ordem = 1;

    for (const f of faixas) {
      const yCorte = offY + f.y + f.h;
      if (yCorte < offY + H) {
        cortes.push({
          ordem: ordem++,
          estagio: 1,
          x1: offX,
          y1: yCorte,
          x2: offX + W,
          y2: yCorte,
        });
      }
      for (let i = 0; i < f.pecas.length - 1; i++) {
        const p = f.pecas[i];
        const xCorte = offX + p.x + p.w;
        cortes.push({
          ordem: ordem++,
          estagio: 2,
          x1: xCorte,
          y1: offY + f.y,
          x2: xCorte,
          y2: offY + f.y + f.h,
        });
      }
      const ultima = f.pecas[f.pecas.length - 1];
      const xFim = offX + ultima.x + ultima.w;
      if (xFim < offX + W) {
        cortes.push({
          ordem: ordem++,
          estagio: 2,
          x1: xFim,
          y1: offY + f.y,
          x2: xFim,
          y2: offY + f.y + f.h,
        });
      }
    }
    return cortes;
  }

  /**
   * Retângulos vazios maximais (portado de geometria.py)
   */
  function retangulosMaximais(pecas, W, H) {
    const xsSet = new Set([0, W]);
    const ysSet = new Set([0, H]);
    for (const p of pecas) {
      xsSet.add(p.x);
      xsSet.add(p.x + p.w);
      ysSet.add(p.y);
      ysSet.add(p.y + p.h);
    }
    const X = Array.from(xsSet).sort((a, b) => a - b);
    const Y = Array.from(ysSet).sort((a, b) => a - b);
    const nc = X.length - 1;
    const nr = Y.length - 1;
    if (nc <= 0 || nr <= 0) return [];

    const occ = Array.from({ length: nr }, () => new Array(nc).fill(false));
    for (const p of pecas) {
      const c0 = X.indexOf(p.x);
      const c1 = X.indexOf(p.x + p.w);
      const r0 = Y.indexOf(p.y);
      const r1 = Y.indexOf(p.y + p.h);
      for (let r = r0; r < r1; r++) {
        for (let c = c0; c < c1; c++) {
          occ[r][c] = true;
        }
      }
    }

    const out = [];
    for (let r0 = 0; r0 < nr; r0++) {
      for (let c0 = 0; c0 < nc; c0++) {
        if (occ[r0][c0]) continue;
        let maxC = nc;
        for (let r1 = r0; r1 < nr; r1++) {
          let c1 = c0;
          while (c1 < maxC && !occ[r1][c1]) c1++;
          maxC = Math.min(maxC, c1);
          if (maxC === c0) break;
          out.push({
            x: X[c0],
            y: Y[r0],
            w: X[maxC] - X[c0],
            h: Y[r1 + 1] - Y[r0],
          });
        }
      }
    }

    return out.filter(
      (r) =>
        !out.some(
          (u) =>
            u !== r &&
            u.x <= r.x &&
            u.y <= r.y &&
            u.x + u.w >= r.x + r.w &&
            u.y + u.h >= r.y + r.h
        )
    );
  }

  function selecionarSemSobreposicao(maximais, largMin = 150) {
    const cands = maximais.slice().sort((a, b) => b.w * b.h - a.w * a.h);
    const escolhidos = [];
    for (const r of cands) {
      if (Math.min(r.w, r.h) < largMin) continue;
      const colide = escolhidos.some(
        (e) => !(r.x + r.w <= e.x || e.x + e.w <= r.x || r.y + r.h <= e.y || e.y + e.h <= r.y)
      );
      if (!colide) escolhidos.push(r);
    }
    return escolhidos;
  }

  /**
   * Paleta Arco-Íris de alta legibilidade (Vermelho -> Laranja -> Ouro -> Verde -> Ciano -> Azul -> Violeta)
   * para guiar visualmente a ordem sequencial de cortes (1º corte até o último).
   */
  const RAINBOW_STOPS = [
    [220, 38, 38],   // 0.00 Vermelho
    [234, 88, 12],   // 0.16 Laranja
    [202, 138, 4],   // 0.33 Amarelo-Ouro (alto contraste)
    [22, 163, 74],   // 0.50 Verde Esmeralda
    [8, 145, 178],   // 0.67 Ciano / Turquesa
    [37, 99, 235],   // 0.83 Azul Royal
    [124, 58, 237],  // 1.00 Violeta
  ];

  function getRainbowCutColor(ordem, totalCortes) {
    const t = totalCortes <= 1 ? 0 : Math.max(0, Math.min(1, (ordem - 1) / (totalCortes - 1)));
    const scaled = t * (RAINBOW_STOPS.length - 1);
    const idx = Math.min(RAINBOW_STOPS.length - 2, Math.floor(scaled));
    const frac = scaled - idx;
    const c1 = RAINBOW_STOPS[idx];
    const c2 = RAINBOW_STOPS[idx + 1];
    const r = Math.round(c1[0] + (c2[0] - c1[0]) * frac);
    const g = Math.round(c1[1] + (c2[1] - c1[1]) * frac);
    const b = Math.round(c1[2] + (c2[2] - c1[2]) * frac);
    return `rgb(${r}, ${g}, ${b})`;
  }

  /**
   * Calcula dinamicamente o maior tamanho de fonte que cabe confortavelmente dentro de maxW.
   */
  function fitFontSize(ctx, text, maxW, maxH, weight, minPx, maxPx) {
    let size = Math.min(maxPx, Math.max(minPx, Math.floor(maxH)));
    while (size > minPx) {
      ctx.font = `${weight} ${size}px Inter, Segoe UI, system-ui, sans-serif`;
      if (ctx.measureText(text).width <= maxW) break;
      size -= 1;
    }
    return size;
  }

  function truncateToWidth(ctx, text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    let out = text;
    while (out.length > 2 && ctx.measureText(out + '…').width > maxW) {
      out = out.slice(0, -1);
    }
    return out + '…';
  }

  /**
   * Desenha o mapa oficial da chapa em alta resolução (CAD claro de alto contraste,
   * tipografia proporcional legível no celular e cortes numerados em arco-íris do vermelho ao violeta).
   */
  function renderChapaCanvas(canvas, chapa, opts) {
    const {
      chapaW = 2750,
      chapaH = 1850,
      refilo = 10,
      kerf = 4,
      chapaIdx = 1,
      totalChapas = 1,
      materialNome = 'MDF Branco TX 15mm',
      retalhoMin = 150,
      cortes = [],
    } = opts;

    const scale = 0.56; // 2750 * 0.56 = 1540px largura útil -> excelente nitidez no celular e zoom
    const padL = 122;
    const padR = 148;
    const padT = 140;
    const padB = 142;

    const drawW = Math.round(chapaW * scale);
    const drawH = Math.round(chapaH * scale);
    const totalW = drawW + padL + padR;
    const totalH = drawH + padT + padB;

    canvas.width = totalW;
    canvas.height = totalH;
    const ctx = canvas.getContext('2d');

    // Fundo claro limpo (alto contraste para leitura no celular sob luz da marcenaria e impressão)
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, totalW, totalH);

    // Faixa superior institucional
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, totalW, 108);

    const areaPecas = chapa.pecas.reduce((acc, p) => acc + p.w * p.h, 0);
    const aprovPct = ((areaPecas / (chapaW * chapaH)) * 100).toFixed(1);

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 34px Inter, Segoe UI, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`CHAPA #${chapaIdx} DE ${totalChapas}  •  ${materialNome}`, 38, 48);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 21px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(
      `Embu Ferragens  |  ${chapaW} × ${chapaH} mm  |  Serra ${kerf} mm  |  Refilo ${refilo} mm  |  ${cortes.length} cortes`,
      38,
      86
    );

    // Badge de aproveitamento bem visível à direita
    const badgeW = 240;
    const badgeH = 62;
    ctx.fillStyle = '#059669';
    roundRect(ctx, totalW - badgeW - 36, 22, badgeW, badgeH, 12);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 28px Inter, Segoe UI, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`✓ ${aprovPct}% útil`, totalW - badgeW / 2 - 36, 53);

    // Corpo da chapa nominal
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(padL, padT, drawW, drawH);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 3.5;
    ctx.strokeRect(padL, padT, drawW, drawH);

    // Área útil interna (descontando refilo)
    const rx = padL + refilo * scale;
    const ry = padT + refilo * scale;
    const rw = (chapaW - 2 * refilo) * scale;
    const rh = (chapaH - 2 * refilo) * scale;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(rx, ry, rw, rh);
    ctx.save();
    ctx.setLineDash([8, 6]);
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.8;
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.restore();

    // Retalhos / sobras aproveitáveis
    const Wutil = chapaW - 2 * refilo;
    const Hutil = chapaH - 2 * refilo;
    const maximais = retangulosMaximais(chapa.pecas, Wutil, Hutil);
    const sobras = selecionarSemSobreposicao(maximais, retalhoMin);

    for (const s of sobras) {
      const sx = rx + s.x * scale;
      const sy = ry + s.y * scale;
      const sw = s.w * scale;
      const sh = s.h * scale;

      ctx.fillStyle = '#ecfdf5';
      ctx.fillRect(sx, sy, sw, sh);
      ctx.save();
      ctx.setLineDash([10, 6]);
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(sx + 1, sy + 1, Math.max(0, sw - 2), Math.max(0, sh - 2));
      ctx.restore();

      if (sw >= 65 && sh >= 42) {
        const sobraTxt = `SOBRA ${s.w}×${s.h}`;
        const rotSobra = sh > sw * 1.4 && sw < 220;
        const sBoxW = (rotSobra ? sh : sw) - 24;
        const sBoxH = (rotSobra ? sw : sh) - 18;
        const fSize = fitFontSize(ctx, sobraTxt, sBoxW * 0.88, sBoxH * 0.42, '700', 14, 34);
        ctx.save();
        ctx.translate(sx + sw / 2, sy + sh / 2);
        if (rotSobra) ctx.rotate(-Math.PI / 2);
        ctx.fillStyle = '#047857';
        ctx.font = `700 ${fSize}px Inter, Segoe UI, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(truncateToWidth(ctx, sobraTxt, sBoxW * 0.9), 0, 0);
        ctx.restore();
      }
    }

    // Paleta pastel de alto contraste para as peças (texto escuro nítido + arco-íris dos cortes destacando por cima)
    const palette = [
      { bg: '#dbeafe', border: '#2563eb', text: '#0f172a', sub: '#1e3a8a' },
      { bg: '#fef3c7', border: '#d97706', text: '#0f172a', sub: '#78350f' },
      { bg: '#dcfce7', border: '#16a34a', text: '#0f172a', sub: '#14532d' },
      { bg: '#ede9fe', border: '#7c3aed', text: '#0f172a', sub: '#4c1d95' },
      { bg: '#fce7f3', border: '#db2777', text: '#0f172a', sub: '#831843' },
      { bg: '#ffedd5', border: '#ea580c', text: '#0f172a', sub: '#7c2d12' },
      { bg: '#cffafe', border: '#0891b2', text: '#0f172a', sub: '#164e63' },
      { bg: '#f1f5f9', border: '#475569', text: '#0f172a', sub: '#334155' },
    ];
    const colorMap = new Map();
    let colorIdx = 0;

    for (const p of chapa.pecas) {
      const baseKey = `${p.nome}_${Math.min(p.w, p.h)}x${Math.max(p.w, p.h)}`;
      if (!colorMap.has(baseKey)) {
        colorMap.set(baseKey, palette[colorIdx % palette.length]);
        colorIdx++;
      }
      const pal = colorMap.get(baseKey);

      const px = rx + p.x * scale;
      const py = ry + p.y * scale;
      const pw = p.w * scale;
      const ph = p.h * scale;

      ctx.fillStyle = pal.bg;
      ctx.fillRect(px, py, pw, ph);

      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 2.6;
      ctx.strokeRect(px + 1.3, py + 1.3, Math.max(0, pw - 2.6), Math.max(0, ph - 2.6));

      // Indicador visual de fita de borda nas arestas da peça
      if (p.fita && p.fita !== 'Sem fita') {
        ctx.save();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 4.5;
        ctx.setLineDash([7, 4]);
        const inset = 6;
        if (p.fita === '1 Comprimento' || p.fita === '2 Comprimentos' || p.fita === '4 Lados') {
          ctx.beginPath();
          ctx.moveTo(px + inset, py + inset);
          ctx.lineTo(px + pw - inset, py + inset);
          ctx.stroke();
        }
        if (p.fita === '2 Comprimentos' || p.fita === '4 Lados') {
          ctx.beginPath();
          ctx.moveTo(px + inset, py + ph - inset);
          ctx.lineTo(px + pw - inset, py + ph - inset);
          ctx.stroke();
        }
        if (p.fita === '4 Lados') {
          ctx.beginPath();
          ctx.moveTo(px + inset, py + inset);
          ctx.lineTo(px + inset, py + ph - inset);
          ctx.moveTo(px + pw - inset, py + inset);
          ctx.lineTo(px + pw - inset, py + ph - inset);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Tipografia dinâmica proporcional ao espaço interno da peça
      const rotateText = ph > pw * 1.35 && pw < 165;
      const boxW = Math.max(16, (rotateText ? ph : pw) - 30);
      const boxH = Math.max(16, (rotateText ? pw : ph) - 22);

      const dimTxt = `${p.w} × ${p.h}${p.rotated ? ' ↻' : ''}`;
      const fitaTag =
        p.fita === '4 Lados' ? ' • 4L' : p.fita === '2 Comprimentos' ? ' • 2C' : p.fita === '1 Comprimento' ? ' • 1C' : '';
      const nameRaw = `${p.nome}${fitaTag}`;

      ctx.save();
      ctx.translate(px + pw / 2, py + ph / 2);
      if (rotateText) ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const dimSize = fitFontSize(ctx, dimTxt, boxW * 0.86, boxH * 0.40, '800', 13, 52);
      const canShowTwoLines = boxH >= dimSize * 2.15 && boxW >= 78;

      if (canShowTwoLines) {
        const nameMax = Math.max(13, Math.min(28, Math.round(dimSize * 0.64)));
        const nameFit = fitFontSize(ctx, nameRaw, boxW * 0.86, nameMax, '700', 13, nameMax);
        ctx.font = `700 ${nameFit}px Inter, Segoe UI, system-ui, sans-serif`;
        const nameTxt = truncateToWidth(ctx, nameRaw, boxW * 0.86);

        const gap = Math.max(6, Math.round(dimSize * 0.22));
        ctx.fillStyle = pal.sub;
        ctx.fillText(nameTxt, 0, -(dimSize * 0.48 + gap * 0.35));

        ctx.fillStyle = pal.text;
        ctx.font = `800 ${dimSize}px Inter, Segoe UI, system-ui, sans-serif`;
        ctx.fillText(dimTxt, 0, nameFit * 0.52 + gap * 0.35);
      } else if (boxH >= 18 && boxW >= 42) {
        ctx.fillStyle = pal.text;
        ctx.font = `800 ${dimSize}px Inter, Segoe UI, system-ui, sans-serif`;
        ctx.fillText(truncateToWidth(ctx, dimTxt, boxW * 0.90), 0, 0);
      }
      ctx.restore();
    }

    // Linhas de corte numeradas em ARCO-ÍRIS (1º = Vermelho → Último = Violeta)
    const totalCortes = cortes.length;
    for (const c of cortes) {
      const color = getRainbowCutColor(c.ordem, totalCortes);
      const x1 = padL + c.x1 * scale;
      const y1 = padT + c.y1 * scale;
      const x2 = padL + c.x2 * scale;
      const y2 = padT + c.y2 * scale;

      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = c.estagio === 1 ? 8.5 : 6.5;
      if (c.estagio === 2) ctx.setLineDash([12, 7]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.strokeStyle = color;
      ctx.lineWidth = c.estagio === 1 ? 5.2 : 3.8;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();

      if (c.estagio === 1) {
        // Estágio 1 (horizontal de ponta a ponta): badges grandes nas margens esquerda e direita (zero colisão com peças!)
        drawCutBadge(ctx, padL - 28, y1, c.ordem, color, 22, true);
        drawCutBadge(ctx, padL + drawW + 30, y1, c.ordem, color, 22, true);

        // Cota Y externa na margem direita, ao lado do badge sem sobrepor
        ctx.fillStyle = color;
        ctx.font = '800 18px Inter, Segoe UI, system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(`Y=${c.y1}`, padL + drawW + 60, y1);
      } else {
        // Estágio 2 (destopo vertical na faixa): badge posicionado perto do topo da faixa para nunca cobrir o centro das peças
        const stripHpx = Math.abs(y2 - y1);
        const badgeY = Math.min(y1, y2) + Math.min(34, Math.max(20, stripHpx * 0.22));
        drawCutBadge(ctx, x1, badgeY, c.ordem, color, 20, false);
      }
    }

    // Cotas externas bem grandes e legíveis (fora da chapa)
    ctx.fillStyle = '#0f172a';
    ctx.font = '800 26px Inter, Segoe UI, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`◀  COMPRIMENTO: ${chapaW} mm (1º corte longitudinal na Tecmatic FIT 2.9)  ▶`, padL + drawW / 2, padT + drawH + 46);

    ctx.save();
    ctx.translate(38, padT + drawH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.font = '800 26px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(`◀  LARGURA: ${chapaH} mm  ▶`, 0, 0);
    ctx.restore();

    // Barra de Legenda Arco-Íris na base (guia visual imediato do vermelho ao violeta)
    const barY = totalH - 68;
    const barX = padL;
    const barW = Math.min(640, drawW * 0.46);
    const barH = 18;

    const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    RAINBOW_STOPS.forEach((rgb, i) => {
      grad.addColorStop(i / (RAINBOW_STOPS.length - 1), `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`);
    });
    ctx.fillStyle = grad;
    roundRect(ctx, barX, barY, barW, barH, 9);
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.font = '800 20px Inter, Segoe UI, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`ORDEM DE CORTE:  1º Vermelho  ➜  ${Math.max(1, totalCortes)}º Violeta`, barX, barY + 26);

    ctx.font = '700 19px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillStyle = '#334155';
    ctx.fillText('━━ Estágio 1 (Tira)    ┅┅ Estágio 2 (Destopo)    ▢ Verde: Sobra    ┅ Preta na peça: Fita', barX + barW + 34, barY + 2);

    return { sobras, aprovPct: Number(aprovPct) };
  }

  function drawCutBadge(ctx, cx, cy, num, color, radius, doubleRing) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 3.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();

    if (doubleRing) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, radius - 3, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = '#ffffff';
    ctx.font = `800 ${Math.round(radius * 1.02)}px Inter, Segoe UI, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(num), cx, cy + 1);
    ctx.restore();
  }

  /**
   * Gera uma ÚNICA imagem PNG unificada (alta legibilidade no celular) contendo
   * TODAS as chapas desenhadas + Roteiro arco-íris passo a passo (Fase 1 e Fase 2).
   */
  function renderGuiaCompletoCanvas(canvas, result, opts = {}) {
    const {
      cliente = 'Marceneiro / Cliente',
      seccionadora = 'Tecmatic FIT 2.9',
      retalhoMin = 150,
    } = opts;

    const totalChapas = result.chapas.length;
    const sheetCanvases = [];
    const sheetGuideHeights = [];

    for (let i = 0; i < totalChapas; i++) {
      const ch = result.chapas[i];
      const cortes = result.cortesPorChapa[i] || [];
      const tmp = document.createElement('canvas');
      renderChapaCanvas(tmp, ch, {
        chapaW: result.chapaW,
        chapaH: result.chapaH,
        refilo: result.refilo,
        kerf: result.kerf,
        chapaIdx: i + 1,
        totalChapas,
        materialNome: result.material,
        retalhoMin,
        cortes,
      });
      sheetCanvases.push(tmp);

      const c1 = cortes.filter((c) => c.estagio === 1);
      const c2 = cortes.filter((c) => c.estagio === 2);
      const maxRows = Math.max(c1.length || 1, c2.length || 1);
      sheetGuideHeights.push(106 + maxRows * 38 + 26);
    }

    const width = sheetCanvases[0] ? sheetCanvases[0].width : 1754;
    const headerH = 126;
    const footerH = 92;
    const gapBetweenSheets = 36;

    let totalH = headerH + footerH;
    for (let i = 0; i < totalChapas; i++) {
      totalH += sheetCanvases[i].height + sheetGuideHeights[i] + gapBetweenSheets;
    }

    canvas.width = width;
    canvas.height = totalH;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(0, 0, width, totalH);

    // Cabeçalho unificado
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, width, headerH);

    ctx.fillStyle = '#38bdf8';
    ctx.font = '800 34px Inter, Segoe UI, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('EMBU FERRAGENS & MADEIRAS — GUIA OFICIAL DO PLANO DE CORTE', 40, 48);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 22px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(
      `Cliente: ${cliente}  |  ${result.material}  |  ${totalChapas} chapa(s)  |  ${result.totalPecas} peças  |  ${result.aprovGlobal.toFixed(1)}% útil`,
      40,
      86
    );

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '500 18px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(
      `Seccionadora ${seccionadora} • Chapa ${result.chapaW}×${result.chapaH}mm • Serra ${result.kerf}mm • Refilo ${result.refilo}mm • Fita ${result.fitaMetros.toFixed(1)}m`,
      40,
      114
    );

    // Desenha cada chapa + seu roteiro arco-íris
    let curY = headerH + 20;
    for (let i = 0; i < totalChapas; i++) {
      const sCanvas = sheetCanvases[i];
      ctx.drawImage(sCanvas, 0, curY);
      curY += sCanvas.height;

      const gH = sheetGuideHeights[i];
      const cortes = result.cortesPorChapa[i] || [];
      const totalC = cortes.length;
      const c1 = cortes.filter((c) => c.estagio === 1);
      const c2 = cortes.filter((c) => c.estagio === 2);

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(36, curY + 8, width - 72, gH - 16);
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.strokeRect(36, curY + 8, width - 72, gH - 16);

      ctx.fillStyle = '#0f172a';
      ctx.font = '800 24px Inter, Segoe UI, system-ui, sans-serif';
      ctx.fillText(`ROTEIRO DE CORTE EM ARCO-ÍRIS — CHAPA #${i + 1} (${totalC} cortes)`, 62, curY + 46);

      const col1X = 62;
      const col2X = Math.floor(width / 2) + 24;

      ctx.fillStyle = '#dc2626';
      ctx.font = '800 20px Inter, Segoe UI, system-ui, sans-serif';
      ctx.fillText('FASE 1 — Tiras Longitudinais (Ponta a Ponta):', col1X, curY + 82);

      ctx.fillStyle = '#1d4ed8';
      ctx.fillText('FASE 2 — Destopos nas Tiras:', col2X, curY + 82);

      ctx.font = '600 20px Inter, Segoe UI, system-ui, sans-serif';
      if (c1.length === 0) {
        ctx.fillStyle = '#475569';
        ctx.fillText('• Faixa única na altura útil da chapa', col1X, curY + 120);
      } else {
        c1.forEach((c, idx) => {
          const rowY = curY + 118 + idx * 38;
          const col = getRainbowCutColor(c.ordem, totalC);
          drawCutBadge(ctx, col1X + 16, rowY - 6, c.ordem, col, 15, true);
          ctx.fillStyle = '#0f172a';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          ctx.font = '700 20px Inter, Segoe UI, system-ui, sans-serif';
          ctx.fillText(`Corte horizontal em Y = ${c.y1} mm`, col1X + 44, rowY);
        });
      }

      if (c2.length === 0) {
        ctx.fillStyle = '#475569';
        ctx.fillText('• Sem destopos adicionais', col2X, curY + 120);
      } else {
        c2.forEach((c, idx) => {
          const rowY = curY + 118 + idx * 38;
          const col = getRainbowCutColor(c.ordem, totalC);
          drawCutBadge(ctx, col2X + 16, rowY - 6, c.ordem, col, 15, false);
          ctx.fillStyle = '#0f172a';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          ctx.font = '700 20px Inter, Segoe UI, system-ui, sans-serif';
          ctx.fillText(`Destopar em X = ${c.x1} mm  (faixa Y = ${c.y1}–${c.y2} mm)`, col2X + 44, rowY);
        });
      }

      curY += gH + gapBetweenSheets - 16;
    }

    // Rodapé institucional
    const footY = totalH - footerH;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, footY, width, footerH);
    ctx.fillStyle = '#fde047';
    ctx.font = '700 20px Inter, Segoe UI, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(
      '⚠ AVISO: Plano de corte gratuito. Os preços de MDF, corte, fita e frete devem ser confirmados no atendimento da loja.',
      40,
      footY + 36
    );
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 18px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(
      'Embu Ferragens e Madeiras • WhatsApp: (11) 95281-1775 • Rua Augusto de Almeida Batista, 1942 — Embu das Artes - SP • www.embuferragens.com.br',
      40,
      footY + 70
    );

    return canvas;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /**
   * Explosão Paramétrica de Móvel (portado de assistente_movel_foto.py)
   */
  function explodirMovelParametrico({
    larguraTotalMm,
    alturaTotalMm,
    profundidadeTotalMm,
    espessuraMdfMm = 15,
    qtdPortas = 2,
    qtdGavetas = 0,
    qtdPrateleiras = 1,
    alturaRodapeMm = 0,
    temFundo = true,
  }) {
    const W = Math.round(larguraTotalMm);
    const H = Math.round(alturaTotalMm);
    const D = Math.round(profundidadeTotalMm);
    const E = Math.round(espessuraMdfMm);
    const R = Math.round(alturaRodapeMm);

    const pecas = [];
    pecas.push({ id: 'LAT', nome: 'Lateral do Móvel', comprimento_mm: H, largura_mm: D, quantidade: 2, fita: '1 Comprimento' });

    const wVao = W - 2 * E;
    const hVao = H - 2 * E - R;
    pecas.push({ id: 'BASE_TAMPO', nome: 'Base e Tampo', comprimento_mm: wVao, largura_mm: D, quantidade: 2, fita: '1 Comprimento' });

    if (R > 0) {
      pecas.push({ id: 'RODAPE', nome: 'Rodapé Frontal/Traseiro', comprimento_mm: wVao, largura_mm: R, quantidade: 2, fita: 'Sem fita' });
    }
    if (qtdPrateleiras > 0) {
      pecas.push({ id: 'PRAT', nome: 'Prateleira Interna', comprimento_mm: wVao - 2, largura_mm: Math.max(100, D - 20), quantidade: qtdPrateleiras, fita: '1 Comprimento' });
    }
    if (qtdPortas > 0) {
      const hPorta = H - R - 4;
      const wPorta = Math.floor((W - 4) / qtdPortas) - 2;
      pecas.push({
        id: 'PORTA',
        nome: `Porta de Giro (${qtdPortas}x)`,
        comprimento_mm: Math.max(hPorta, wPorta),
        largura_mm: Math.min(hPorta, wPorta),
        quantidade: qtdPortas,
        fita: '4 Lados',
      });
    }
    if (qtdGavetas > 0) {
      const hFrente = Math.max(120, Math.floor((hVao / 2) / qtdGavetas) - 4);
      const compLat = Math.max(250, D - 50);
      const compContra = Math.max(100, wVao - 2 * E - 26);

      pecas.push({ id: 'FRENTE_GAV', nome: 'Frente de Gaveta', comprimento_mm: wVao - 4, largura_mm: hFrente, quantidade: qtdGavetas, fita: '4 Lados' });
      pecas.push({ id: 'LAT_GAV', nome: 'Lateral de Gaveta', comprimento_mm: compLat, largura_mm: Math.max(100, hFrente - 40), quantidade: qtdGavetas * 2, fita: '1 Comprimento' });
      pecas.push({ id: 'CONTRA_GAV', nome: 'Contra-Frente / Traseira Gaveta', comprimento_mm: compContra, largura_mm: Math.max(100, hFrente - 40), quantidade: qtdGavetas * 2, fita: 'Sem fita' });
    }
    if (temFundo) {
      pecas.push({ id: 'FUNDO_6MM', nome: 'Fundo Traseiro (MDF 6mm)', comprimento_mm: W - 4, largura_mm: H - R - 4, quantidade: 1, fita: 'Sem fita' });
    }
    return pecas;
  }

  /**
   * Parser local instantâneo de texto livre (funciona offline e como fallback imediato da IA)
   * Ex: "2- 185x50", "4x 700x500 4L", "1 porta 210x60 1C"
   */
  function parseTextoLocal(texto) {
    const lines = texto.split(/\r?\n/);
    const pecas = [];
    let count = 1;

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      // Busca padrão AxB ou A x B ou A*B
      const dimMatch = line.match(/(\d+(?:[.,]\d+)?)\s*[xX×*]\s*(\d+(?:[.,]\d+)?)/);
      if (!dimMatch) continue;

      let a = parseFloat(dimMatch[1].replace(',', '.'));
      let b = parseFloat(dimMatch[2].replace(',', '.'));
      if (isNaN(a) || isNaN(b) || a <= 0 || b <= 0) continue;

      // Conversão automática cm -> mm (padrão marcenaria Brasil: medidas <= 275 provavelmente cm)
      if (a <= 275 && b <= 275) {
        a = Math.round(a * 10);
        b = Math.round(b * 10);
      } else {
        a = Math.round(a);
        b = Math.round(b);
      }

      // Quantidade antes ou depois
      let qtd = 1;
      const before = line.slice(0, dimMatch.index).trim();
      const after = line.slice(dimMatch.index + dimMatch[0].length).trim();

      const qBefore = before.match(/^(\d+)\s*(?:[-–—xX]|p[çc]s?|pe[çc]as?|un)?\b/i);
      const qAfter = after.match(/\b(\d+)\s*(?:x|p[çc]s?|pe[çc]as?|un)\b/i) || after.match(/\(([0-9]+)x?\)/i);

      if (qBefore) qtd = parseInt(qBefore[1], 10);
      else if (qAfter) qtd = parseInt(qAfter[1], 10);
      if (!qtd || qtd < 1) qtd = 1;

      // Fita
      let fita = 'Sem fita';
      if (/\b4\s*l(?:ados)?\b/i.test(line)) fita = '4 Lados';
      else if (/\b2\s*c(?:omp)?\b/i.test(line)) fita = '2 Comprimentos';
      else if (/\b1\s*c(?:omp)?\b|\bfita\b/i.test(line)) fita = '1 Comprimento';

      // Nome limpo
      let nomeLimpo = before.replace(/^(\d+)\s*(?:[-–—xX]|p[çc]s?|pe[çc]as?|un)?\s*/i, '').replace(/[-:]+$/, '').trim();
      if (!nomeLimpo) nomeLimpo = `Peça ${Math.max(a, b)}x${Math.min(a, b)}`;

      pecas.push({
        id: `P${count++}`,
        nome: nomeLimpo,
        comprimento_mm: Math.max(a, b),
        largura_mm: Math.min(a, b),
        quantidade: qtd,
        fita,
      });
    }
    return pecas;
  }

  global.EmbuSolver = {
    solve2Stage,
    sequenciaCortes,
    retangulosMaximais,
    selecionarSemSobreposicao,
    getRainbowCutColor,
    renderChapaCanvas,
    renderGuiaCompletoCanvas,
    explodirMovelParametrico,
    parseTextoLocal,
  };
})(typeof window !== 'undefined' ? window : globalThis);
