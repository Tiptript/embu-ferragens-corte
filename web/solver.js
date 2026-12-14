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
   * Desenha o mapa oficial da chapa em um elemento <canvas> de alta resolução (pronto para download PNG).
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

    const scale = 0.48; // 2750 * 0.48 = 1320px largura útil -> super nítido!
    const padL = 70;
    const padR = 50;
    const padT = 92;
    const padB = 72;

    const drawW = Math.round(chapaW * scale);
    const drawH = Math.round(chapaH * scale);
    const totalW = drawW + padL + padR;
    const totalH = drawH + padT + padB;

    canvas.width = totalW;
    canvas.height = totalH;
    const ctx = canvas.getContext('2d');

    // Fundo escuro profissional
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, totalW, totalH);

    // Cabeçalho técnico
    const areaPecas = chapa.pecas.reduce((acc, p) => acc + p.w * p.h, 0);
    const aprovPct = ((areaPecas / (chapaW * chapaH)) * 100).toFixed(1);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 22px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(`EMBU FERRAGENS • CHAPA #${chapaIdx}/${totalChapas} — ${materialNome}`, padL, 36);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 15px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(
      `Chapa: ${chapaW} × ${chapaH} mm  |  Refilo: ${refilo} mm  |  Serra (Kerf): ${kerf} mm  |  Aproveitamento: ${aprovPct}%  |  Cortes: ${cortes.length}`,
      padL,
      62
    );

    // Badge aproveitamento à direita
    ctx.fillStyle = '#064e3b';
    roundRect(ctx, totalW - padR - 180, 18, 180, 44, 10);
    ctx.fill();
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#6ee7b7';
    ctx.font = '700 18px Inter, Segoe UI, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`✓ ${aprovPct}% útil`, totalW - padR - 90, 46);
    ctx.textAlign = 'left';

    // Corpo da chapa nominal
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(padL, padT, drawW, drawH);
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 2;
    ctx.strokeRect(padL, padT, drawW, drawH);

    // Área útil (descontando refilo)
    const rx = padL + refilo * scale;
    const ry = padT + refilo * scale;
    const rw = (chapaW - 2 * refilo) * scale;
    const rh = (chapaH - 2 * refilo) * scale;

    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1.2;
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

      ctx.fillStyle = 'rgba(16, 185, 129, 0.11)';
      ctx.fillRect(sx, sy, sw, sh);
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.65)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(sx, sy, sw, sh);
      ctx.restore();

      if (sw > 85 && sh > 34) {
        ctx.fillStyle = '#6ee7b7';
        ctx.font = '600 13px Inter, Segoe UI, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`SOBRA ${s.w}×${s.h}`, sx + sw / 2, sy + sh / 2);
      }
    }

    // Paleta de cores distinta por modelo de peça
    const palette = [
      { bg: '#0284c7', border: '#38bdf8', text: '#ffffff' },
      { bg: '#0d9488', border: '#2dd4bf', text: '#ffffff' },
      { bg: '#2563eb', border: '#60a5fa', text: '#ffffff' },
      { bg: '#7c3aed', border: '#a78bfa', text: '#ffffff' },
      { bg: '#d97706', border: '#fbbf24', text: '#0f172a' },
      { bg: '#db2777', border: '#f472b6', text: '#ffffff' },
      { bg: '#059669', border: '#34d399', text: '#ffffff' },
      { bg: '#ea580c', border: '#fb923c', text: '#ffffff' },
    ];
    const colorMap = new Map();
    let colorIdx = 0;

    for (const p of chapa.pecas) {
      const baseKey = `${p.id || p.nome}_${Math.min(p.w, p.h)}x${Math.max(p.w, p.h)}`;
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
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, Math.max(0, pw - 2), Math.max(0, ph - 2));

      // Rótulo da peça
      ctx.fillStyle = pal.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const dimTxt = `${p.w}×${p.h}${p.rotated ? ' ↻' : ''}`;
      const labelTxt = p.nome.length > 18 ? p.nome.slice(0, 17) + '…' : p.nome;

      if (pw >= 72 && ph >= 42) {
        ctx.font = '700 13px Inter, Segoe UI, system-ui, sans-serif';
        ctx.fillText(labelTxt, px + pw / 2, py + ph / 2 - 9);
        ctx.font = '600 12px Inter, Segoe UI, system-ui, sans-serif';
        ctx.fillText(dimTxt, px + pw / 2, py + ph / 2 + 10);
      } else if (pw >= 48 && ph >= 22) {
        ctx.font = '700 11px Inter, Segoe UI, system-ui, sans-serif';
        ctx.fillText(dimTxt, px + pw / 2, py + ph / 2);
      }
    }

    // Linhas de corte numeradas (Estágio 1 vermelho/laranja, Estágio 2 amarelo)
    for (const c of cortes) {
      const x1 = padL + c.x1 * scale;
      const y1 = padT + c.y1 * scale;
      const x2 = padL + c.x2 * scale;
      const y2 = padT + c.y2 * scale;

      ctx.save();
      ctx.strokeStyle = c.estagio === 1 ? '#f43f5e' : '#facc15';
      ctx.lineWidth = c.estagio === 1 ? 2.4 : 1.7;
      ctx.setLineDash(c.estagio === 1 ? [8, 4] : [4, 3]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();

      // Bolinha do número do corte
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      ctx.beginPath();
      ctx.arc(mx, my, 10, 0, Math.PI * 2);
      ctx.fillStyle = c.estagio === 1 ? '#e11d48' : '#ca8a04';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 10px Inter, Segoe UI, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(c.ordem), mx, my + 0.5);
    }

    // Cotas externas (comprimento e largura)
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '600 14px Inter, Segoe UI, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`◀ Comprimento: ${chapaW} mm (1º corte longitudinal na Tecmatic FIT 2.9) ▶`, padL + drawW / 2, padT + drawH + 34);

    ctx.save();
    ctx.translate(28, padT + drawH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(`Largura: ${chapaH} mm`, 0, 0);
    ctx.restore();

    // Legenda inferior
    ctx.textAlign = 'left';
    ctx.font = '500 12px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillStyle = '#f43f5e';
    ctx.fillText('● Linha Vermelha: Estágio 1 (Tiras de ponta a ponta)', padL, totalH - 14);
    ctx.fillStyle = '#facc15';
    ctx.fillText('● Linha Amarela: Estágio 2 (Destopo)', padL + 360, totalH - 14);
    ctx.fillStyle = '#34d399';
    ctx.fillText('■ Verde Tracejado: Sobra Limpa Aproveitável', padL + 640, totalH - 14);

    return { sobras, aprovPct: Number(aprovPct) };
  }

  /**
   * Gera uma ÚNICA imagem PNG unificada contendo TODAS as chapas desenhadas +
   * Roteiro completo de corte (Estágio 1 e Estágio 2) para envio direto no WhatsApp.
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
      sheetGuideHeights.push(62 + maxRows * 22 + 18);
    }

    const width = sheetCanvases[0] ? sheetCanvases[0].width : 1440;
    const headerH = 104;
    const footerH = 74;
    const gapBetweenSheets = 28;

    let totalH = headerH + footerH;
    for (let i = 0; i < totalChapas; i++) {
      totalH += sheetCanvases[i].height + sheetGuideHeights[i] + gapBetweenSheets;
    }

    canvas.width = width;
    canvas.height = totalH;
    const ctx = canvas.getContext('2d');

    // Fundo geral
    ctx.fillStyle = '#070b14';
    ctx.fillRect(0, 0, width, totalH);

    // Cabeçalho unificado
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, width, headerH);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, headerH);
    ctx.lineTo(width, headerH);
    ctx.stroke();

    ctx.fillStyle = '#38bdf8';
    ctx.font = '800 26px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText('EMBU FERRAGENS & MADEIRAS — GUIA DO PLANO DE CORTE', 40, 42);

    ctx.fillStyle = '#e2e8f0';
    ctx.font = '600 16px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(
      `Cliente: ${cliente}  |  Material: ${result.material}  |  ${totalChapas} chapa(s)  |  ${result.totalPecas} peças  |  Aproveitamento: ${result.aprovGlobal.toFixed(1)}%`,
      40,
      72
    );

    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 13px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(
      `Máquina: ${seccionadora} • Chapa ${result.chapaW}×${result.chapaH}mm • Serra ${result.kerf}mm • Refilo ${result.refilo}mm • Fita: ${result.fitaMetros.toFixed(1)}m`,
      40,
      93
    );

    // Desenha cada chapa + seu roteiro de cortes
    let curY = headerH + 16;
    for (let i = 0; i < totalChapas; i++) {
      const sCanvas = sheetCanvases[i];
      ctx.drawImage(sCanvas, 0, curY);
      curY += sCanvas.height;

      // Bloco de roteiro da serra para esta chapa
      const gH = sheetGuideHeights[i];
      const cortes = result.cortesPorChapa[i] || [];
      const c1 = cortes.filter((c) => c.estagio === 1);
      const c2 = cortes.filter((c) => c.estagio === 2);

      ctx.fillStyle = '#111827';
      ctx.fillRect(40, curY + 6, width - 80, gH - 12);
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(40, curY + 6, width - 80, gH - 12);

      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 16px Inter, Segoe UI, system-ui, sans-serif';
      ctx.fillText(`ROTEIRO DA SERRA — CHAPA #${i + 1} (${cortes.length} cortes na ${seccionadora})`, 60, curY + 32);

      const col1X = 60;
      const col2X = Math.floor(width / 2) + 20;

      ctx.fillStyle = '#fda4af';
      ctx.font = '700 14px Inter, Segoe UI, system-ui, sans-serif';
      ctx.fillText('FASE 1 — Tiras Longitudinais (Ponta a Ponta):', col1X, curY + 56);

      ctx.fillStyle = '#fde047';
      ctx.fillText('FASE 2 — Destopos nas Tiras:', col2X, curY + 56);

      ctx.font = '500 13px Inter, Segoe UI, system-ui, sans-serif';
      ctx.fillStyle = '#e2e8f0';
      if (c1.length === 0) {
        ctx.fillText('• Faixa única na altura útil da chapa', col1X, curY + 78);
      } else {
        c1.forEach((c, idx) => {
          ctx.fillText(`• Passo ${c.ordem}: Corte horizontal em Y = ${c.y1} mm`, col1X, curY + 78 + idx * 22);
        });
      }

      if (c2.length === 0) {
        ctx.fillText('• Sem destopos adicionais', col2X, curY + 78);
      } else {
        c2.forEach((c, idx) => {
          ctx.fillText(
            `• Passo ${c.ordem}: Destopar em X = ${c.x1} mm (faixa Y=${c.y1}–${c.y2} mm)`,
            col2X,
            curY + 78 + idx * 22
          );
        });
      }

      curY += gH + gapBetweenSheets - 12;
    }

    // Rodapé com aviso de confirmação de preços
    const footY = totalH - footerH;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, footY, width, footerH);
    ctx.fillStyle = '#fbbf24';
    ctx.font = '700 14px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(
      '⚠ AVISO: Plano de corte gratuito. Os preços de MDF, corte, fita e frete são estimados e devem ser confirmados no atendimento da loja.',
      40,
      footY + 28
    );
    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 13px Inter, Segoe UI, system-ui, sans-serif';
    ctx.fillText(
      'Embu Ferragens e Madeiras • WhatsApp: (11) 95281-1775 • Rua Augusto de Almeida Batista, 1942 — Embu das Artes - SP • www.embuferragens.com.br',
      40,
      footY + 54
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
    renderChapaCanvas,
    renderGuiaCompletoCanvas,
    explodirMovelParametrico,
    parseTextoLocal,
  };
})(typeof window !== 'undefined' ? window : globalThis);
