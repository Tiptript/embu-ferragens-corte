/**
 * Cloudflare Pages Function — /api/gemini
 * Serverless no Edge (100% grátis, nunca dorme, chave GEMINI_API_KEY segura no painel Cloudflare).
 */

const PROMPT_EXTRACTION = `Você é o assistente oficial de planejamento de corte da Embu Ferragens (marcenaria profissional no Brasil).
Extraia a lista de peças de madeira (MDF/Compensado) a partir do texto ou foto fornecida.

REGRAS OBRIGATÓRIAS:
1. Medidas como '185x50', '135x40', '65x20' estão em CENTÍMETROS (cm). Converta TODAS para MILÍMETROS (mm) multiplicando por 10.
   Se já estiverem em milhares (ex: 1850x500), mantenha como mm.
2. Notações como '2- 140x20', '2x 65x20', '4 peças 70x50' indicam quantidade (inteiro >= 1).
3. Defina comprimento_mm >= largura_mm sempre que possível.
4. Fitas de borda: '4L' -> todos true; '1C' -> fita_sup true; '2C' -> fita_sup e fita_inf true. Caso não mencionado, false.
5. Agrupe por material (padrão: 'MDF Branco TX 15mm').

Responda EXCLUSIVAMENTE com JSON puro válido (sem crases markdown):
{
  "materiais": [
    {
      "material": "MDF Branco TX 15mm",
      "pecas": [
        {
          "id": "P1",
          "nome": "Peça 1850x500",
          "comprimento_mm": 1850,
          "largura_mm": 500,
          "quantidade": 1,
          "fita_sup": false,
          "fita_inf": false,
          "fita_esq": false,
          "fita_dir": false
        }
      ]
    }
  ]
}`;

const PROMPT_FURNITURE = `Você é um projetista sênior de móveis planejados no Brasil.
Analise a fotografia deste móvel e identifique sua estrutura construtiva.

Responda EXCLUSIVAMENTE em JSON puro válido (sem crases markdown):
{
  "tipo_movel": "Balcão / Armário Inferior / Guarda-Roupa / Cômoda / Nicho",
  "descricao_visual": "Descrição curta em português do móvel identificado",
  "portas_detectadas": 2,
  "tipo_porta": "giro",
  "gavetas_detectadas": 0,
  "prateleiras_detectadas": 1,
  "tem_rodape": false,
  "altura_rodape_sugerida_mm": 0
}`;

export async function onRequestPost(context) {
  const { request, env } = context;
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  };

  try {
    const apiKey = env.GEMINI_API_KEY || env.GOOGLE_API_KEY;
    if (!apiKey) {
      return new Response(
        JSON.stringify({
          error:
            'Chave GEMINI_API_KEY não configurada no painel do Cloudflare Pages (Settings → Variables and Secrets).',
        }),
        { status: 503, headers }
      );
    }

    const body = await request.json();
    const mode = body.mode === 'furniture' ? 'furniture' : 'extract';
    const parts = [{ text: mode === 'furniture' ? PROMPT_FURNITURE : PROMPT_EXTRACTION }];

    if (body.texto && String(body.texto).trim()) {
      parts.push({ text: `Entrada textual do operador/cliente:\n${String(body.texto).trim()}` });
    }
    if (body.imageBase64) {
      parts.push({
        inline_data: {
          mime_type: body.mimeType || 'image/jpeg',
          data: String(body.imageBase64),
        },
      });
    }

    const models = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];
    let lastError = 'Nenhum modelo respondeu.';

    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(
        apiKey
      )}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
        }),
      });

      if (resp.ok) {
        const data = await resp.json();
        const rawText =
          data?.candidates?.[0]?.content?.parts
            ?.map((p) => p.text || '')
            .join('\n')
            .trim() || '';

        if (!rawText) {
          lastError = 'Resposta vazia do Gemini.';
          continue;
        }

        const cleaned = rawText
          .replace(/^```[a-zA-Z]*\n/, '')
          .replace(/\n```$/, '')
          .trim();

        let parsed;
        try {
          parsed = JSON.parse(cleaned);
        } catch (_) {
          const match = cleaned.match(/(\{[\s\S]*\})/);
          if (!match) {
            lastError = 'JSON inválido retornado pela IA.';
            continue;
          }
          parsed = JSON.parse(match[1]);
        }

        return new Response(JSON.stringify(parsed), { status: 200, headers });
      } else {
        const errTxt = await resp.text();
        lastError = `HTTP ${resp.status} (${model}): ${errTxt.slice(0, 180)}`;
        if (resp.status !== 404 && resp.status !== 429 && resp.status !== 503) {
          break;
        }
      }
    }

    return new Response(JSON.stringify({ error: lastError }), { status: 502, headers });
  } catch (err) {
    return new Response(JSON.stringify({ error: err?.message || 'Erro interno na função IA.' }), {
      status: 500,
      headers,
    });
  }
}
