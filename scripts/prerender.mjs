/**
 * Prerender estático pós-build (100% local, sem dependências de terceiros).
 *
 * Para cada rota conhecida, gera um dist/<rota>/index.html com o <head>
 * (title, meta description, canonical, Open Graph, Twitter e JSON-LD) já
 * preenchido e, no blog, com o conteúdo do artigo embutido no #root.
 * Assim, Google e LLMs recebem os sinais de SEO e o texto sem executar JS,
 * enquanto a SPA React continua assumindo o controle no cliente.
 *
 * Usa o esbuild (já presente como dependência do Vite) para transpilar o
 * manifesto de rotas em TypeScript no momento do build.
 */
import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');

async function loadRoutes() {
  const tmpFile = path.join(root, `routes-${Date.now()}.mjs`);
  await build({
    entryPoints: [path.join(__dirname, 'routes.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    outfile: tmpFile,
    logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(tmpFile).href);
  fs.rmSync(tmpFile, { force: true });
  return mod.getRoutes();
}

/** JSON-LD seguro: evita quebrar o </script> com conteúdo malicioso/acentos. */
const jsonLdScript = (obj) =>
  `<script type="application/ld+json" data-managed-jsonld="true">${JSON.stringify(obj).replace(
    /</g,
    '\\u003c'
  )}</script>`;

const escAttr = (s) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function buildHead(route) {
  const meta = [
    `<title>${escText(route.title)}</title>`,
    `<meta name="description" content="${escAttr(route.description)}" />`,
    `<link rel="canonical" href="${escAttr(route.canonical)}" />`,
    `<meta property="og:title" content="${escAttr(route.title)}" />`,
    `<meta property="og:description" content="${escAttr(route.description)}" />`,
    `<meta property="og:image" content="${escAttr(route.ogImage)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="Pousada Coração da Ilha em Encantadas. Reservas: (41) 3426-9043" />`,
    `<meta property="og:url" content="${escAttr(route.canonical)}" />`,
    `<meta property="og:type" content="${route.ogType}" />`,
    `<meta property="og:site_name" content="Pousada Coração da Ilha" />`,
    `<meta property="og:locale" content="pt_BR" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escAttr(route.title)}" />`,
    `<meta name="twitter:description" content="${escAttr(route.description)}" />`,
    `<meta name="twitter:image" content="${escAttr(route.ogImage)}" />`,
  ];
  const jsonLd = (route.jsonLd || []).map(jsonLdScript);
  return [...meta, ...jsonLd].join('\n    ');
}

/** Remove as tags de SEO já presentes no shell para evitar duplicidade. */
function stripManagedHead(html) {
  return html
    .replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta\s+name=["']description["'][^>]*>/gi, '')
    .replace(/<link\s+rel=["']canonical["'][^>]*>/gi, '')
    .replace(/<meta\s+property=["']og:[^"']*["'][^>]*>/gi, '')
    .replace(/<meta\s+name=["']twitter:[^"']*["'][^>]*>/gi, '')
    .replace(/<script[^>]*data-managed-jsonld=["']true["'][^>]*>[\s\S]*?<\/script>/gi, '');
}

function renderRoute(shell, route) {
  let html = stripManagedHead(shell);
  html = html.replace(/<\/head>/i, `    ${buildHead(route)}\n  </head>`);
  if (route.bodyHtml) {
    html = html.replace(
      /<div id="root">\s*<\/div>/i,
      `<div id="root">${route.bodyHtml}</div>`
    );
  }
  return html;
}

function writeRoute(route, html) {
  const target =
    route.path === '/'
      ? path.join(distDir, 'index.html')
      : path.join(distDir, route.path, 'index.html');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, html, 'utf8');
  return path.relative(distDir, target);
}

async function main() {
  const shellPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(shellPath)) {
    console.error('[prerender] dist/index.html não encontrado. Rode "vite build" antes.');
    process.exit(1);
  }
  const shell = fs.readFileSync(shellPath, 'utf8');
  const routes = await loadRoutes();

  let count = 0;
  for (const route of routes) {
    const html = renderRoute(shell, route);
    const rel = writeRoute(route, html);
    count += 1;
    console.log(`[prerender] ${route.path} -> ${rel}`);
  }

  // Páginas estáticas do blog (public/blog) usam o MESMO CSS compilado do app
  // (padrão da index, sem CSS simplificado próprio): troca o placeholder
  // __APP_CSS_HREF__ pelo asset vigente do shell em cada página do blog no dist.
  const cssMatch = shell.match(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+\.css)"/) ||
    shell.match(/<link[^>]+href="([^"]+\.css)"[^>]+rel="stylesheet"/);
  const appCss = cssMatch ? cssMatch[1] : null;
  if (appCss) {
    const blogDir = path.join(distDir, 'blog');
    if (fs.existsSync(blogDir)) {
      for (const d of fs.readdirSync(blogDir)) {
        const f = path.join(blogDir, d, 'index.html');
        if (fs.existsSync(f)) {
          const html = fs.readFileSync(f, 'utf8');
          if (html.includes('__APP_CSS_HREF__')) {
            fs.writeFileSync(f, html.split('__APP_CSS_HREF__').join(appCss), 'utf8');
            console.log(`[prerender] blog/${d} -> CSS do app ${appCss}`);
          }
        }
      }
    }
  } else {
    console.warn('[prerender] CSS do app não encontrado no shell; páginas do blog sem CSS compilado.');
  }
  const extra=[];try{for(const d of fs.readdirSync(path.join(root,'public','blog'))){if(fs.existsSync(path.join(root,'public','blog',d,'index.html'))){const c='https://www.coracaodailha.com.br/blog/'+d;if(!routes.some(r=>r.canonical===c))extra.push(c);}}}catch(e){}
  fs.writeFileSync(path.join(distDir, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${routes.map(route => `<url><loc>${escText(route.canonical)}</loc></url>`).join('')}${extra.map(c=>`<url><loc>${escText(c)}</loc></url>`).join('')}</urlset>`);
  console.log(`[prerender] ${count} rotas pré-renderizadas.`);
}

main().catch((err) => {
  console.error('[prerender] falhou:', err);
  process.exit(1);
});
