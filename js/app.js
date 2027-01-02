const state = {
  products: [],
  filtered: [],
  heroItems: [],
  heroExport: [],
  nicheBanner: null,
  nicheFilter: null,
  category: "Todas",
  marketplace: "Todos",
  query: "",
  sort: "random"
};

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

const els = {
  grid: $("#productsGrid"),
  categoryChips: $("#categoryChips"),
  categorySelect: $("#categorySelect"),
  resultCount: $("#resultCount"),
  nicheChip: $("#nicheFilterChip"),
  nicheChipLabel: $("#nicheFilterChipLabel"),
  nicheChipClear: $("#nicheFilterChipClear"),
  emptyState: $("#emptyState"),
  
  heroTop3: $("#heroTop3"),
  heroMarquee: $("#heroMarquee"),
  heroMarqueeTrack: $("#heroMarqueeTrack"),

  sortSelect: $("#sortSelect"),
  marketplaceSelect: $("#marketplaceSelect"),

  searchForm: $("#searchForm"),
  searchInput: $("#searchInput"),

  mobileSearchForm: $("#mobileSearchForm"),
  mobileSearchInput: $("#mobileSearchInput"),

  mainNav: $("#mainNav"),
  menuButton: $("#menuButton")
};

/* =========================================================
   UTILITÁRIOS
========================================================= */

function formatBRL(value) {
  const number = Number(value);
  if (value === null || value === undefined || Number.isNaN(number)) {
    return "";
  }
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL"
  }).format(number);
}

function safeText(value) {
  return String(value ?? "");
}

function escapeHTML(value) {
  return safeText(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeAttribute(value) {
  return escapeHTML(value);
}

/* =========================================================
   PRODUTO VÁLIDO
========================================================= */

function productKey(product) {
  return safeText(product?.affiliate_url).trim() || safeText(product?.title).trim().toLocaleLowerCase("pt-BR");
}

function isValidProduct(product) {
  const empty = product?.is_empty_card;
  return !(empty === true || empty === "true" || empty === 1 || empty === "1");
}

/* =========================================================
   DEDUPLICAÇÃO SEMÂNTICA
   A mesma oferta pode voltar com outro anúncio/título (ex.:
   o mesmo medidor de pressão como "Equipamento para Medir
   Pressão..." e "Digital Aferidor de Pressão...", mesma foto
   e preço a centavos de diferença). productKey (URL/título
   exatos) não pega isso, então comparamos também imagem,
   título parecido e preço próximo — critério conservador,
   para não esconder produtos genuinamente diferentes.
========================================================= */

const TITLE_STOPWORDS = new Set([
  "de", "da", "do", "das", "dos", "para", "com", "sem", "e", "a", "o",
  "as", "os", "em", "no", "na", "nos", "nas", "por", "ao", "aos", "um",
  "uma", "uns", "umas", "que", "seu", "sua", "mais", "ideal", "novo", "nova"
]);

function normalizeTitleTokens(title) {
  const tokens = new Set(
    safeText(title)
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase("pt-BR")
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter(token => token.length > 2 && !TITLE_STOPWORDS.has(token))
      .map(token => token.length > 4 && token.endsWith("s") ? token.slice(0, -1) : token)
  );
  // Mesmo medidor, substantivo generico diferente no anuncio:
  // "Equipamento para Medir Pressao", "Aparelho de Pressao" e
  // "Monitor de Pressao" (caso JZIKI, 28/12) viram o mesmo token.
  if (tokens.has("pressao")) {
    tokens.delete("equipamento");
    tokens.delete("monitor");
    tokens.delete("aparelho");
    tokens.add("medidorpressao");
  }
  return tokens;
}

function normalizeImageKey(imageUrl) {
  const raw = safeText(imageUrl).trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    // Ignora query (tamanhos/assinaturas do CDN) e mantém host+caminho.
    return `${url.hostname.toLocaleLowerCase("pt-BR")}${url.pathname.toLocaleLowerCase("pt-BR")}`;
  } catch {
    return raw.split("?")[0].toLocaleLowerCase("pt-BR");
  }
}

function priceRelativeDiff(a, b) {
  const pa = Number(a?.price || 0);
  const pb = Number(b?.price || 0);
  if (pa <= 0 || pb <= 0) return Infinity;
  return Math.abs(pa - pb) / Math.max(pa, pb);
}

/* Mesmo produto? Regras (qualquer uma basta):
   - mesma URL/título exatos (productKey);
   - mesma imagem e preço até 20% de diferença (a guarda de
     preço preserva variantes que reusam a foto);
   - título muito parecido (>= 3 palavras significativas em
     comum e >= 50% do título menor) e preço quase igual
     (até 5% de diferença).
   Por padrão só dentro da mesma loja: a mesma oferta em outra
   loja é uma opção de compra distinta e continua na grade.
   Nas seleções de destaque (hero, nicho, celular) usamos
   crossStore=true, para não repetir o produto nem entre lojas. */
function isSameProduct(a, b, { crossStore = false } = {}) {
  if (!a || !b || !isValidProduct(a) || !isValidProduct(b)) return false;
  if (productKey(a) === productKey(b)) return true;
  if (!crossStore &&
      getMarketplaceCanonicalName(a.marketplace) !== getMarketplaceCanonicalName(b.marketplace)) {
    return false;
  }

  const imageA = normalizeImageKey(a.image_url);
  const imageB = normalizeImageKey(b.image_url);
  if (imageA && imageA === imageB && priceRelativeDiff(a, b) <= 0.20) {
    return true;
  }

  if (priceRelativeDiff(a, b) <= 0.05) {
    const tokensA = normalizeTitleTokens(a.title);
    const tokensB = normalizeTitleTokens(b.title);
    if (tokensA.size && tokensB.size) {
      const shared = [...tokensA].filter(token => tokensB.has(token)).length;
      const containment = shared / Math.min(tokensA.size, tokensB.size);
      if (shared >= 3 && containment >= 0.5) return true;
    }
  }
  return false;
}

function isSameAsAny(product, list, options) {
  return list.some(other => isSameProduct(product, other, options));
}

/* Remove duplicatas semânticas mantendo a melhor oferta de
   cada produto (maior desconto, depois score, depois menor
   preço), na posição da primeira aparição. */
function dedupeProducts(products, options) {
  const kept = [];
  for (const product of products) {
    const index = kept.findIndex(other => isSameProduct(product, other, options));
    if (index === -1) {
      kept.push(product);
      continue;
    }
    const current = kept[index];
    const better =
      Number(product.discount || 0) > Number(current.discount || 0) ||
      (Number(product.discount || 0) === Number(current.discount || 0) &&
        (Number(product.score || 0) > Number(current.score || 0) ||
          (Number(product.score || 0) === Number(current.score || 0) &&
            Number(product.price || Infinity) < Number(current.price || Infinity))));
    if (better) kept[index] = product;
  }
  return kept;
}

/* =========================================================
   LEITURA DO JSON
========================================================= */

function loadProducts() {
  if (Array.isArray(window.__VASY_PRODUCTS__)) {
    return Promise.resolve(window.__VASY_PRODUCTS__);
  }
  const timestamp = new Date().getTime();
  return fetch(`data/produtos.json?v=${timestamp}`, { cache: "no-store" })
    .then(response => {
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.json();
    });
}

/* O produtos.json atual é uma lista de produtos. Se a exportação
   passar a vir como objeto ({ produtos: [...], hero: [...] } e
   variações de nome), normalizamos aqui: a grade usa a lista e
   o hero usa a lista de destaques exportada, quando existir. */
function normalizeProductsPayload(payload) {
  if (Array.isArray(payload)) return { products: payload, hero: [] };
  if (payload && typeof payload === "object") {
    const products = payload.produtos || payload.products || payload.ofertas || payload.items || [];
    const hero = payload.hero || payload.hero_items || payload.heroItems ||
      payload.destaques_hero || payload.ofertas_hero || payload.destaques || [];
    return {
      products: Array.isArray(products) ? products : [],
      hero: Array.isArray(hero) ? hero : []
    };
  }
  return { products: [], hero: [] };
}

/* =========================================================
   MARKETPLACES
========================================================= */

function normalizeMarketplace(marketplace) {
  return safeText(marketplace).trim();
}

function getMarketplaceCanonicalName(marketplace) {
  const original = normalizeMarketplace(marketplace);
  const name = original.toLowerCase();

  if (name.includes("mercado livre")) return "Mercado Livre";
  if (name.includes("amazon")) return "Amazon";
  if (name.includes("magalu") || name.includes("magazine luiza")) return "Magalu";
  if (name.includes("shopee")) return "Shopee";
  return original || "Outro";
}

function getMarketplaceLogo(marketplace) {
  const canonical = getMarketplaceCanonicalName(marketplace);
  if (canonical === "Mercado Livre") return "assets/images/logos/logo_mercadolivre.png";
  if (canonical === "Amazon") return "assets/images/logos/logo_amazon.png";
  if (canonical === "Magalu") return "assets/images/logos/logo_magalu.png";
  if (canonical === "Shopee") return "assets/images/logos/logo_shopee.png";
  return "";
}

function getMarketplaceButtonText(marketplace) {
  const canonical = getMarketplaceCanonicalName(marketplace);
  if (canonical === "Amazon") return "Ver na Amazon";
  if (canonical === "Mercado Livre") return "Ver no Mercado Livre";
  if (canonical === "Magalu") return "Ver no Magalu";
  if (canonical === "Shopee") return "Ver na Shopee";
  return "Ver no marketplace";
}

function buildMarketplaceFilter() {
  const marketplaces = [
    "Todos",
    ...new Set(
      state.products
        .filter(isValidProduct)
        .map(product => getMarketplaceCanonicalName(product.marketplace))
        .filter(Boolean)
    )
  ];

  els.marketplaceSelect.innerHTML = "";

  marketplaces.forEach(marketplace => {
    const option = document.createElement("option");
    option.value = marketplace;
    option.textContent = marketplace === "Todos" ? "Todos os marketplaces" : marketplace;
    els.marketplaceSelect.appendChild(option);
  });

  if (!marketplaces.includes(state.marketplace)) {
    state.marketplace = "Todos";
  }
  els.marketplaceSelect.value = state.marketplace;
}

/* =========================================================
   ÍCONES DE CATEGORIAS
========================================================= */

function getCategoryIcon(category) {
  const name = safeText(category).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

  const icons = {
    all: `<svg viewBox="0 0 24 24"><path d="M12 3l1.8 4.6L18.5 9l-4.7 1.4L12 15l-1.8-4.6L5.5 9l4.7-1.4Z"></path><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9Z"></path></svg>`,
    phone: `<svg viewBox="0 0 24 24"><rect x="7" y="2.5" width="10" height="19" rx="2.2"></rect><path d="M10.5 5h3"></path><path d="M11 18.5h2"></path></svg>`,
    computer: `<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="1.8"></rect><path d="M9 20h6"></path><path d="M12 16v4"></path></svg>`,
    tv: `<svg viewBox="0 0 24 24"><rect x="2.5" y="5" width="19" height="13" rx="2"></rect><path d="m8 2.5 4 2.5 4-2.5"></path><path d="M9 21h6"></path></svg>`,
    home: `<svg viewBox="0 0 24 24"><path d="M3 11.5 12 4l9 7.5"></path><path d="M5.5 10.5V20h13v-9.5"></path><path d="M9.5 20v-5.5h5V20"></path></svg>`,
    beauty: `<svg viewBox="0 0 24 24"><path d="M10 3.5c1.2 1 2.8 1 4 0v4h-4Z"></path><rect x="8.5" y="7.5" width="7" height="3.5"></rect><path d="M7.5 11h9v9a1.5 1.5 0 0 1-1.5 1.5h-6A1.5 1.5 0 0 1 7.5 20Z"></path></svg>`,
    health: `<svg viewBox="0 0 24 24"><path d="M12 20.5S4 15.5 4 9.8A4.6 4.6 0 0 1 12 6a4.6 4.6 0 0 1 8 3.8c0 5.7-8 10.7-8 10.7Z"></path><path d="M12 8.5v5M9.5 11h5"></path></svg>`,
    kitchen: `<svg viewBox="0 0 24 24"><path d="M5 10h14l-1.2 9a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8Z"></path><path d="M3.5 10h17"></path><path d="M9 6.5c0-1.5 1.5-1.5 1.5-3M13.5 6.5c0-1.5 1.5-1.5 1.5-3"></path></svg>`,
    appliance: `<svg viewBox="0 0 24 24"><rect x="6" y="2.5" width="12" height="19" rx="2"></rect><path d="M6 9.5h12"></path><path d="M9 5.5v1.5M9 12.5v3"></path></svg>`,
    audio: `<svg viewBox="0 0 24 24"><path d="M4 14v-2a8 8 0 0 1 16 0v2"></path><rect x="3" y="13.5" width="4.5" height="7" rx="2"></rect><rect x="16.5" y="13.5" width="4.5" height="7" rx="2"></rect></svg>`,
    sport: `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"></circle><path d="M12 3.5v17M3.5 12h17M6 6c2.5 2 2.5 10 0 12M18 6c-2.5 2-2.5 10 0 12"></path></svg>`,
    game: `<svg viewBox="0 0 24 24"><path d="M7.5 8h9a4.5 4.5 0 0 1 4.2 6.2l-1.3 3.1a2 2 0 0 1-3 .8L14.5 16h-5l-1.9 2.1a2 2 0 0 1-3-.8l-1.3-3.1A4.5 4.5 0 0 1 7.5 8Z"></path><path d="M7.5 11v4M5.5 13h4"></path><circle cx="16.3" cy="11.8" r=".8"></circle><circle cx="18.3" cy="14" r=".8"></circle></svg>`,
    toy: `<svg viewBox="0 0 24 24"><path d="M9 4a2.5 2.5 0 1 1 5 0h4v5a2.5 2.5 0 1 0 0 5v6H9a2.5 2.5 0 1 1 0-5H4V9h5Z"></path></svg>`,
    tool: `<svg viewBox="0 0 24 24"><path d="M14.5 6.5a4 4 0 0 1 5.3-3.8l-2.9 2.9 1 2.4 2.4 1a4 4 0 0 1-5.3 3.5L7 20.5a2.1 2.1 0 0 1-3-3l8-8Z"></path></svg>`,
    pet: `<svg viewBox="0 0 24 24"><circle cx="6.5" cy="8" r="2"></circle><circle cx="12" cy="5.5" r="2"></circle><circle cx="17.5" cy="8" r="2"></circle><path d="M8 20c1.2 1 6.8 1 8 0 1.6-1.3 1.3-4.4-.6-5.7-1.9-1.3-4.9-1.3-6.8 0C6.7 15.6 6.4 18.7 8 20Z"></path></svg>`,
    fashion: `<svg viewBox="0 0 24 24"><path d="M8.5 4 3.5 7.5l2 3L8 9v11h8V9l2.5 1.5 2-3L15.5 4a3.5 3.5 0 0 1-7 0Z"></path></svg>`,
    baby: `<svg viewBox="0 0 24 24"><circle cx="12" cy="13.5" r="7"></circle><path d="M12 6.5c-.2-2.2 1.8-3.2 3.2-2.2"></path><circle cx="9.6" cy="12.8" r=".7" fill="currentColor" stroke="none"></circle><circle cx="14.4" cy="12.8" r=".7" fill="currentColor" stroke="none"></circle><path d="M9.6 16.2c1.4 1.1 3.4 1.1 4.8 0"></path></svg>`,
    book: `<svg viewBox="0 0 24 24"><path d="M5 3.5h13a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1H5Z"></path><path d="M5 3.5v17M9 8h6M9 11.5h6"></path></svg>`,
    food: `<svg viewBox="0 0 24 24"><path d="M7 3v7M4.5 3v4a2.5 2.5 0 0 0 5 0V3M7 10v11"></path><path d="M17.5 3c-1.8 1.6-2.5 4-2.5 6.5 0 2 1 3 2.5 3V21"></path></svg>`,
    car: `<svg viewBox="0 0 24 24"><path d="M4 16 5.8 9.5A2 2 0 0 1 7.7 8h8.6a2 2 0 0 1 1.9 1.5L20 16"></path><path d="M3 16h18v4h-2.5M3 20h2.5"></path><circle cx="7.5" cy="17.5" r="1.6"></circle><circle cx="16.5" cy="17.5" r="1.6"></circle></svg>`,
    stationery: `<svg viewBox="0 0 24 24"><path d="m14.5 4.5 5 5L8 21H3v-5Z"></path><path d="m12.5 6.5 5 5"></path></svg>`,
    tag: `<svg viewBox="0 0 24 24"><path d="M3.5 12.5v-9h9L21 12l-8.5 8.5Z"></path><circle cx="8" cy="8" r="1.6"></circle></svg>`
  };

  if (name === "todas" || name === "todos") return icons.all;
  if (name.includes("celular") || name.includes("telefone") || name.includes("comunicacao")) return icons.phone;
  if (name.includes("videogame") || name.includes("game")) return icons.game;
  if (name.includes("brinquedo")) return icons.toy;
  if (name.includes("computador") || name.includes("informatica") || name === "pc" || name.includes("notebook")) return icons.computer;
  if (name.includes("portatei")) return icons.phone;
  if (name.includes("eletronico") || name.includes("tv") || name.includes("dispositivo")) return icons.tv;
  if (name.includes("cozinha")) return icons.kitchen;
  if (name.includes("eletrodomest")) return icons.appliance;
  if (name.includes("casa") || name.includes("decoracao") || name.includes("moveis")) return icons.home;
  if (name.includes("saude") || name.includes("cuidado")) return icons.health;
  if (name.includes("beleza") || name.includes("perfume")) return icons.beauty;
  if (name.includes("audio") || name.includes("fone")) return icons.audio;
  if (name.includes("esporte") || name.includes("aventura")) return icons.sport;
  if (name.includes("ferramenta") || name.includes("construcao")) return icons.tool;
  if (name.includes("automot")) return icons.car;
  if (name.includes("pet")) return icons.pet;
  if (name.includes("moda") || name.includes("vestuario") || name.includes("calcado")) return icons.fashion;
  if (name.includes("bebe")) return icons.baby;
  if (name.includes("livro")) return icons.book;
  if (name.includes("alimento") || name.includes("bebida")) return icons.food;
  if (name.includes("papelaria") || name.includes("escritorio")) return icons.stationery;
  if (name.includes("jogo")) return icons.game;

  return icons.tag;
}

function getCategoryColors(category, index) {
  const name = safeText(category).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const palettes = {
    todas: ["#d8ff7a", "#8ee000", "#61b800"],
    casa: ["#ffb347", "#ff7a18", "#e85d04"],
    cozinha: ["#ff8fab", "#f43f5e", "#be123c"],
    moda: ["#e879f9", "#a855f7", "#7e22ce"],
    esporte: ["#38bdf8", "#0284c7", "#075985"],
    beleza: ["#fda4af", "#ec4899", "#be185d"],
    saude: ["#5eead4", "#14b8a6", "#0f766e"],
    eletronico: ["#93c5fd", "#3b82f6", "#1d4ed8"],
    computador: ["#a5b4fc", "#6366f1", "#4338ca"],
    celular: ["#67e8f9", "#06b6d4", "#0e7490"],
    ferramenta: ["#fde047", "#eab308", "#a16207"],
    automotivo: ["#fca5a5", "#ef4444", "#991b1b"],
    pet: ["#fdba74", "#f97316", "#c2410c"],
    bebe: ["#f9a8d4", "#db2777", "#9d174d"],
    livro: ["#c4b5fd", "#8b5cf6", "#5b21b6"],
    alimento: ["#fcd34d", "#f59e0b", "#b45309"],
    papelaria: ["#f0abfc", "#d946ef", "#86198f"],
    brinquedo: ["#fda4af", "#fb7185", "#e11d48"],
    game: ["#a78bfa", "#7c3aed", "#4c1d95"],
    eletro: ["#7dd3fc", "#0ea5e9", "#0369a1"],
    audio: ["#fca5a5", "#dc2626", "#7f1d1d"]
  };
  for (const [key, colors] of Object.entries(palettes)) {
    if (name.includes(key)) return colors;
  }
  const fallback = [
    ["#93c5fd", "#2563eb", "#1e40af"], ["#f0abfc", "#c026d3", "#86198f"],
    ["#fdba74", "#ea580c", "#9a3412"], ["#5eead4", "#0d9488", "#115e59"],
    ["#fda4af", "#e11d48", "#881337"], ["#fde68a", "#d97706", "#92400e"]
  ];
  return fallback[index % fallback.length];
}

function buildCategories() {
  const valid = state.products.filter(isValidProduct);
  const counts = new Map();
  valid.forEach(product => {
    if (product.category) counts.set(product.category, (counts.get(product.category) || 0) + 1);
  });
  const categories = ["Todas", ...counts.keys()];

  els.categoryChips.innerHTML = "";

  if (els.categorySelect) {
    els.categorySelect.innerHTML = categories.map(category => {
      const total = category === "Todas" ? valid.length : counts.get(category) || 0;
      const label = `${category} (${total} ${total === 1 ? "oferta" : "ofertas"})`;
      return `<option value="${escapeAttribute(category)}">${escapeHTML(label)}</option>`;
    }).join("");
    els.categorySelect.value = state.nicheFilter ? "Todas" : state.category;
  }

  categories.forEach((category, categoryIndex) => {
    const total = category === "Todas" ? valid.length : counts.get(category) || 0;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "category-item" + (category === state.category && !state.nicheFilter ? " active" : "");
    button.setAttribute("aria-pressed", String(category === state.category && !state.nicheFilter));
    button.setAttribute("aria-label", `${category}: ${total} ${total === 1 ? "oferta" : "ofertas"}`);
    const [catLight, catMain, catDark] = getCategoryColors(category, categoryIndex);
    button.style.setProperty("--cat-light", catLight);
    button.style.setProperty("--cat-main", catMain);
    button.style.setProperty("--cat-dark", catDark);
    button.innerHTML = `
      <span class="category-icon">${getCategoryIcon(category)}</span>
      <span class="category-name">${escapeHTML(category)}</span>
      <span class="category-count">${total} ${total === 1 ? "oferta" : "ofertas"}</span>
    `;
    button.addEventListener("click", () => {
      state.category = category;
      state.nicheFilter = null;
      buildCategories();
      applyFilters();
      document.querySelector("#ofertas").scrollIntoView({ behavior: "smooth", block: "start" });
    });
    els.categoryChips.appendChild(button);
  });
}

function cleanTitle(title, maxLength = 74) {
  let clean = safeText(title).replace(/\s+/g, " ").trim();
  const separators = [" | ", " - ", " – ", " — "];
  for (const separator of separators) {
    if (clean.includes(separator)) {
      clean = clean.split(separator)[0].trim();
      break;
    }
  }
  if (clean.length > maxLength) {
    clean = clean.substring(0, maxLength - 3).trim() + "...";
  }
  return clean;
}

/* =========================================================
   CARDS & BANNERS
========================================================= */

function productCard(product) {
  const article = document.createElement("article");
  article.className = "product-card";
  const discount = Number(product.discount || 0);
  const oldPrice = Number(product.old_price || 0);
  const price = Number(product.price || 0);
  const isSuperDeal = discount >= 60;

  if (isSuperDeal) { article.classList.add("super-deal"); }
  const marketplaceLogo = safeText(product.marketplace_logo).trim() || getMarketplaceLogo(product.marketplace);
  const marketplaceName = getMarketplaceCanonicalName(product.marketplace);
  const buttonText = getMarketplaceButtonText(product.marketplace);

  article.innerHTML = `
    ${isSuperDeal ? `<span class="super-deal-label">OFERTA IMPERDÍVEL</span>` : ""}
    <div class="card-marketplace-corner">
      ${marketplaceLogo ? `<img class="marketplace-logo" src="${escapeAttribute(marketplaceLogo)}" alt="${escapeAttribute(marketplaceName)}" loading="lazy">` : `<span class="marketplace-name">${escapeHTML(marketplaceName)}</span>`}
    </div>
    <div class="card-media">
      ${discount > 0 ? `<span class="discount-badge">-${discount}%</span>` : ""}
      <div class="product-image-wrap">
        <img class="product-image" src="${escapeAttribute(product.image_url)}" alt="${escapeAttribute(product.title)}" loading="lazy">
      </div>
    </div>
    <div class="card-content">
      <span class="product-category">${escapeHTML(product.category)}</span>
      <h3 class="product-title">${escapeHTML(product.title)}</h3>
      <div class="product-price-area">
        ${oldPrice > price ? `<span class="old-price">De <s>${formatBRL(oldPrice)}</s></span>` : `<span class="old-price">&nbsp;</span>`}
        <strong class="current-price">${formatBRL(price)}</strong>
        <a class="market-button" href="${escapeAttribute(product.affiliate_url)}" target="_blank" rel="noopener sponsored">
          ${escapeHTML(buttonText)}
          <span>↗</span>
        </a>
      </div>
    </div>
  `;
  return article;
}

/* =========================================================
   BANNER DE NICHO — cada nicho com a sua cor
   Agrupa as categorias canônicas (e nomes legados do JSON)
   em nichos; fundo escuro mantido, cor do nicho no acento,
   selo, botão e detalhes. O nicho do dia é escolhido entre
   os mais fortes da vitrine e rotaciona a cada dia.
========================================================= */

const NICHES = [
  { key: "beleza", label: "Beleza", color: "#ff69b4", light: "#ff9ecd", ink: "#2b0a1c",
    categories: ["Beleza", "Saúde e Cuidados Pessoais", "Beleza Saude"],
    tagline: "Skincare, cabelo e cuidados pessoais com desconto de verdade, direto nas lojas oficiais." },
  { key: "casa-cozinha", label: "Casa e Cozinha", color: "#ff8a3d", light: "#ffb37a", ink: "#2b1400",
    categories: ["Casa e Decoração", "Cozinha"],
    tagline: "Para deixar a casa mais prática e bonita sem pagar preço cheio." },
  { key: "ferramentas", label: "Ferramentas e Construção", color: "#ffc21c", light: "#ffd95e", ink: "#2b1e00",
    categories: ["Ferramentas e Construção"],
    tagline: "Ferramenta boa com preço de oportunidade para obra, reforma e manutenção." },
  { key: "eletronicos", label: "Eletrônicos e Informática", color: "#38b6ff", light: "#8fd8ff", ink: "#06283d",
    categories: ["Eletrônicos e TV", "Computadores e Informática", "Celulares e Comunicação", "Dispositivos Amazon", "Pc", "Eletronicos Portateis"],
    tagline: "TV, celular, informática e gadgets com desconto real nas lojas oficiais." },
  { key: "games", label: "Games", color: "#8b5cf6", light: "#c4a1ff", ink: "#ffffff",
    categories: ["Videogames"],
    tagline: "Jogos e acessórios para aproveitar sem estourar o orçamento." },
  { key: "pet", label: "Pet Shop", color: "#14c8b0", light: "#7deeda", ink: "#04302a",
    categories: ["Pet Shop"],
    tagline: "Tudo para o seu pet com preço mais leve para você." },
  { key: "brinquedos", label: "Brinquedos e Jogos", color: "#ffcf3f", light: "#ffe27a", ink: "#2b2100",
    categories: ["Brinquedos e Jogos"],
    tagline: "Diversão para a criançada com desconto de verdade." },
  { key: "esportes", label: "Esportes e Aventura", color: "#2fd35f", light: "#8bf0a8", ink: "#06300f",
    categories: ["Esportes e Aventura"],
    tagline: "Equipamento e vestuário para se mexer pagando menos." },
  { key: "moda", label: "Moda e Vestuário", color: "#c084fc", light: "#dcb8ff", ink: "#2a0a45",
    categories: ["Moda e Vestuário"],
    tagline: "Roupas, calçados e acessórios selecionados com desconto real." },
  { key: "alimentos", label: "Alimentos e Bebidas", color: "#ff6b5e", light: "#ffa79d", ink: "#330b07",
    categories: ["Alimentos e Bebidas"],
    tagline: "Para encher a despensa sem pesar no bolso." },
  { key: "bebes", label: "Bebês", color: "#7dd3fc", light: "#bae6fd", ink: "#082f49",
    categories: ["Bebês"],
    tagline: "Cuidados e enxoval do bebê com preço de oportunidade." },
  { key: "livros", label: "Livros", color: "#e0b15c", light: "#f2d194", ink: "#2b1d05",
    categories: ["Livros"],
    tagline: "Boa leitura com desconto para montar a sua estante." },
  { key: "automotivo", label: "Automotivo", color: "#a8bdd3", light: "#cfdce9", ink: "#16222e",
    categories: ["Automotivo"],
    tagline: "Acessórios e cuidados para o carro pagando menos." },
  { key: "papelaria", label: "Papelaria e Escritório", color: "#e9c46a", light: "#f4dc9a", ink: "#2b2105",
    categories: ["Papelaria e Escritório"],
    tagline: "Material de escritório e estudo com desconto real." }
];

function normalizeCategoryName(category) {
  return safeText(category)
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .trim().toLocaleLowerCase("pt-BR");
}

NICHES.forEach(niche => {
  niche.categorySet = new Set(niche.categories.map(normalizeCategoryName));
});

function nicheOfProduct(product) {
  const name = normalizeCategoryName(product?.category);
  return NICHES.find(niche => niche.categorySet.has(name)) || null;
}

function isNicheBannerContext() {
  // O banner é a quebra da grade principal: aparece na vitrine
  // sem filtro. Filtrando/buscando, ele sai e os produtos dele
  // voltam para a grade (nada some da vitrine).
  return !state.nicheFilter &&
    state.category === "Todas" &&
    !state.query.trim() &&
    state.marketplace === "Todos";
}

function buildNicheBanner() {
  const pool = state.products.filter(product =>
    isValidProduct(product) &&
    !isSameAsAny(product, state.heroItems, { crossStore: true }) &&
    Number(product.discount || 0) > 0 &&
    Number(product.price || 0) > 0 &&
    safeText(product.affiliate_url).trim() &&
    safeText(product.image_url).trim() &&
    safeText(product.title).trim()
  );

  const candidates = NICHES.map(niche => {
    const items = dedupeProducts(
      pool
        .filter(product => niche.categorySet.has(normalizeCategoryName(product.category)))
        .sort((a, b) =>
          Number(b.discount || 0) - Number(a.discount || 0) ||
          Number(b.score || 0) - Number(a.score || 0)
        ),
      { crossStore: true }
    );
    const top3 = items.slice(0, 3);
    const avgTop3 = top3.length
      ? top3.reduce((sum, product) => sum + Number(product.discount || 0), 0) / top3.length
      : 0;
    const superCount = items.filter(product => Number(product.discount || 0) >= 60).length;
    return {
      niche,
      items,
      top3,
      avgTop3,
      // Força do nicho: desconto médio dos 3 destaques, volume
      // de ofertas e presença de super ofertas.
      strength: avgTop3 + Math.min(items.length, 12) * 0.8 + superCount * 2
    };
  })
    // Nicho elegível: pelo menos 3 produtos e descontos bons.
    .filter(candidate =>
      candidate.items.length >= 3 &&
      candidate.avgTop3 >= 30 &&
      Number(candidate.top3[0]?.discount || 0) >= 35
    )
    .sort((a, b) => b.strength - a.strength);

  if (!candidates.length) {
    state.nicheBanner = null;
    return;
  }

  // Rotação diária entre os nichos mais fortes: muda a cada dia,
  // sem repetir sempre o mesmo, e fica estável durante o dia.
  const strongest = candidates.slice(0, 4);
  const now = new Date();
  const dayNumber = Math.floor(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000
  );
  const chosen = strongest[dayNumber % strongest.length];

  state.nicheBanner = {
    niche: chosen.niche,
    items: chosen.top3,
    total: chosen.items.length
  };
}

function nicheBannerElement() {
  const { niche, items, total } = state.nicheBanner;
  const section = document.createElement("article");
  section.className = "niche-banner";
  section.dataset.niche = niche.key;
  section.style.setProperty("--niche", niche.color);
  section.style.setProperty("--niche-light", niche.light);
  section.style.setProperty("--niche-ink", niche.ink);
  section.setAttribute("aria-label", `Destaque do nicho ${niche.label}`);

  const cards = items.map(product => {
    const discount = Number(product.discount || 0);
    const oldPrice = Number(product.old_price || 0);
    const price = Number(product.price || 0);
    return `
      <a class="niche-card" href="${escapeAttribute(product.affiliate_url)}" target="_blank" rel="noopener sponsored">
        ${discount > 0 ? `<span class="niche-card-off">-${discount}%</span>` : ""}
        <img src="${escapeAttribute(product.image_url)}" alt="${escapeAttribute(product.title)}" loading="lazy">
        <h4>${escapeHTML(cleanTitle(product.title, 80))}</h4>
        ${oldPrice > price ? `<span class="niche-card-old">De <s>${formatBRL(oldPrice)}</s></span>` : ""}
        <strong class="niche-card-price">${formatBRL(price)}</strong>
        <span class="niche-card-store">${escapeHTML(getMarketplaceCanonicalName(product.marketplace))}</span>
      </a>
    `;
  }).join("");

  section.innerHTML = `
    <div class="niche-banner-grid">
      <div class="niche-banner-copy">
        <span class="niche-kicker">✦ NICHO EM DESTAQUE</span>
        <h3>${escapeHTML(niche.label)} em <em>oferta</em></h3>
        <p>${escapeHTML(niche.tagline)}</p>
        <p class="niche-banner-meta">${total} ${total === 1 ? "oferta" : "ofertas"} neste nicho hoje</p>
        <button class="niche-banner-button" type="button">Ver ofertas de ${escapeHTML(niche.label)} <span>→</span></button>
      </div>
      <div class="niche-cards">${cards}</div>
    </div>
  `;

  section.querySelector(".niche-banner-button").addEventListener("click", () => {
    state.nicheFilter = niche;
    state.category = "Todas";
    buildCategories();
    applyFilters();
    document.querySelector("#ofertas").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  return section;
}

/* =========================================================
   CONVITE WHATSAPP — segunda quebra da grade
   WhatsApp é o canal principal (botão grande); Instagram,
   Telegram e Pinterest entram como secundários, menores.
   URLs reutilizadas exatamente como já estavam no rodapé
   do site (e o convite do grupo, também no bot_whatsapp).
========================================================= */

const SOCIAL_LINKS = {
  whatsapp: "https://chat.whatsapp.com/IQx2CZN3iutAzV49PNfB9J?s=sh&p=a&mlu=4&ilr=4",
  instagram: "https://www.instagram.com/vasy.ofertas/",
  telegram: "https://t.me/vasyofertas",
  pinterest: "https://br.pinterest.com/vasyofertas/"
};

const SOCIAL_ICON_PATHS = {
  whatsapp: "M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z",
  instagram: "M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zM12 0C8.741 0 8.333.014 7.053.072 2.695.272.273 2.69.073 7.052.014 8.333 0 8.741 0 12c0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98C8.333 23.986 8.741 24 12 24c3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98C15.668.014 15.259 0 12 0zm0 5.838a6.162 6.162 0 100 12.324 6.162 6.162 0 000-12.324zM12 16a4 4 0 110-8 4 4 0 010 8zm6.406-11.845a1.44 1.44 0 100 2.881 1.44 1.44 0 000-2.881z",
  telegram: "M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.562 8.161c-.18 1.897-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.905-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.506-.163-.907-.25-1.353-.255-.632-.007-.905.346-.905.346s.013.005.02.013c.068.084.281.334 1.157.652.89.324 2.115.772 3.018 1.1.916.333 1.405.516 1.874.686.636.231 1.233.275 1.761.135.597-.159 1.825-.745 2.083-1.464.258-.72.258-1.336.181-1.464-.077-.128-.283-.205-.595-.36z",
  pinterest: "M12.017 0C5.396 0 .029 5.367.029 11.987c0 5.079 3.158 9.417 7.618 11.162-.105-.949-.199-2.403.041-3.439.219-.937 1.406-5.957 1.406-5.957s-.359-.72-.359-1.781c0-1.663.967-2.911 2.168-2.911 1.024 0 1.518.769 1.518 1.688 0 1.029-.653 2.567-.992 3.992-.285 1.193.6 2.165 1.775 2.165 2.128 0 3.768-2.245 3.768-5.487 0-2.861-2.063-4.869-5.008-4.869-3.41 0-5.409 2.562-5.409 5.199 0 1.033.394 2.143.889 2.741.099.12.112.225.085.345-.09.375-.293 1.199-.334 1.363-.053.225-.172.271-.401.165-1.495-.69-2.433-2.878-2.433-4.646 0-3.776 2.748-7.252 7.951-7.252 4.168 0 7.392 2.967 7.392 6.923 0 4.135-2.607 7.462-6.233 7.462-1.214 0-2.354-.629-2.758-1.379l-.749 2.848c-.269 1.045-1.004 2.352-1.498 3.146 1.123.345 2.306.535 3.55.535 6.607 0 11.985-5.365 11.985-11.987C23.97 5.366 18.625.002 12.017 0z"
};

function socialIcon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${SOCIAL_ICON_PATHS[name]}"/></svg>`;
}

/* Rotina real de envios do grupo: 3 por dia, sem spam */
const WHATSAPP_SENDS = [
  { icon: "☀️", period: "Manhã", time: "11:30", text: "As primeiras ofertas do dia para você aproveitar cedo." },
  { icon: "🌤️", period: "Tarde", time: "15:30", text: "Novidades que entraram e descontos que continuam valendo." },
  { icon: "🌙", period: "Noite", time: "19:30", text: "O fechamento do dia com as melhores oportunidades." }
];

function shortOfferTitle(title, maxLength = 54) {
  const clean = safeText(title).trim();
  if (clean.length <= maxLength) return clean;
  const cut = clean.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 24 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

/* Ofertas da conversa do celular: as mais fortes da vitrine
   atual, fora do top 3 do hero e do banner de nicho. */
function whatsappOfferItems() {
  const excluded = [
    ...state.heroItems,
    ...(state.nicheBanner ? state.nicheBanner.items : [])
  ];
  const seen = [];
  const candidates = state.products
    .filter(product =>
      isValidProduct(product) &&
      safeText(product.image_url).trim() &&
      safeText(product.affiliate_url).trim() &&
      Number(product.price) > 0 &&
      Number(product.discount) > 0
    )
    .sort((a, b) => Number(b.discount || 0) - Number(a.discount || 0));

  const pick = allowExcluded => {
    const items = [];
    for (const product of candidates) {
      if (isSameAsAny(product, seen, { crossStore: true }) ||
          (!allowExcluded && isSameAsAny(product, excluded, { crossStore: true }))) continue;
      seen.push(product);
      items.push(product);
      if (items.length === 3) break;
    }
    return items;
  };

  const items = pick(false);
  return items.length >= 2 ? items : [...items, ...pick(true)].slice(0, 3);
}

function whatsappInviteElement() {
  const section = document.createElement("article");
  section.className = "whatsapp-invite";
  section.setAttribute("aria-label", "Convite para o grupo VIP no WhatsApp e outras redes do VASY");

  const secondary = [
    ["instagram", "Instagram"],
    ["telegram", "Telegram"],
    ["pinterest", "Pinterest"]
  ].map(([key, label]) => `
        <a class="whatsapp-invite-social" href="${SOCIAL_LINKS[key]}" target="_blank" rel="noopener noreferrer">
          ${socialIcon(key)}<span>${label}</span>
        </a>`).join("");

  const offers = whatsappOfferItems();
  const messages = offers.length
    ? offers.map((product, index) => {
        const discount = Math.round(Number(product.discount || 0));
        const oldPrice = Number(product.old_price || 0);
        const marketplaceName = getMarketplaceCanonicalName(product.marketplace);
        return `
        <a class="whatsapp-msg" href="${escapeAttribute(product.affiliate_url)}" target="_blank" rel="noopener sponsored">
          <img src="${escapeAttribute(product.image_url)}" alt="" loading="lazy">
          <span class="whatsapp-msg-body">
            <strong>🔥 ${escapeHTML(shortOfferTitle(product.title))}</strong>
            <span class="whatsapp-msg-prices">${oldPrice > Number(product.price) ? `<s>${formatBRL(oldPrice)}</s> ` : ""}<b>${formatBRL(product.price)}</b>${discount > 0 ? ` <i>-${discount}%</i>` : ""}</span>
            <span class="whatsapp-msg-link">Ver ${marketplaceName ? `na ${escapeHTML(marketplaceName)}` : "a oferta"} ↗</span>
          </span>
          <time>${WHATSAPP_SENDS[index % WHATSAPP_SENDS.length].time}</time>
        </a>`;
      }).join("")
    : `
        <p class="whatsapp-bubble">🔥 As ofertas selecionadas de hoje já estão aqui!</p>
        <p class="whatsapp-bubble">Só entra desconto de verdade. Toque na oferta e compre na loja oficial. ✅</p>`;

  const routineRows = WHATSAPP_SENDS.map(send => `
        <div class="whatsapp-routine-row">
          <span class="whatsapp-routine-icon" aria-hidden="true">${send.icon}</span>
          <span class="whatsapp-routine-text">
            <strong>${send.period} · ${send.time}</strong>
            <span>${send.text}</span>
          </span>
        </div>`).join("");

  section.innerHTML = `
    <div class="whatsapp-invite-grid">
      <div class="whatsapp-invite-copy">
        <span class="whatsapp-invite-kicker">GRUPO VIP NO WHATSAPP</span>
        <h3>Receba as melhores ofertas no seu <em>WhatsApp</em></h3>
        <p>Ofertas selecionadas todos os dias, só com desconto de verdade, direto no seu celular. Você toca, compra na loja oficial e pronto — sem precisar ficar procurando.</p>
        <ul class="whatsapp-invite-benefits">
          <li>✓ Só desconto de verdade</li>
          <li>✓ Direto no celular</li>
          <li>✓ Lojas oficiais</li>
          <li>✓ Só 3 envios por dia, sem encher seu WhatsApp</li>
        </ul>
        <a class="whatsapp-invite-button" href="${SOCIAL_LINKS.whatsapp}" target="_blank" rel="noopener noreferrer">
          ${socialIcon("whatsapp")}<span>Entrar no grupo VIP</span>
        </a>
        <div class="whatsapp-invite-secondary">
          <span class="whatsapp-invite-secondary-label">Também estamos no</span>
          <div class="whatsapp-invite-socials">${secondary}
          </div>
        </div>
      </div>
      <div class="whatsapp-visual">
        <div class="whatsapp-phone">
          <div class="whatsapp-phone-notch" aria-hidden="true"></div>
          <div class="whatsapp-chat-header">
            <img class="whatsapp-chat-avatar" src="favicon.png" alt="">
            <span class="whatsapp-chat-title"><strong>VASY - Ofertas e Achados 🔥</strong><small>Grupo VIP</small></span>
            <span class="whatsapp-chat-dots" aria-hidden="true">•••</span>
          </div>
          <div class="whatsapp-chat-body">
            <span class="whatsapp-chat-day">HOJE</span>${messages}
          </div>
          <div class="whatsapp-phone-input" aria-hidden="true"><span>Mensagem</span><span>🎤</span></div>
        </div>
        <div class="whatsapp-routine">
          <div class="whatsapp-routine-head">
            <strong>Sua rotina de ofertas</strong>
            <span>✓ sem spam</span>
          </div>${routineRows}
          <p class="whatsapp-routine-foot">Só 3 mensagens por dia. Nada de encher seu WhatsApp.</p>
        </div>
      </div>
    </div>
  `;
  return section;
}

/* =========================================================
   FAIXA DE CONFIANÇA — terceira quebra da grade
   Sem destaque de produto: reforça o diferencial da VASY
   no meio da grade, respondendo a dúvida de quem viu preço
   baixo. Textos fixos, sem mencionar automação.
========================================================= */

const TRUST_SEALS = [
  {
    icon: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20 6 9 17l-5-5"/></svg>`,
    title: "Desconto real, sem preço inflado",
    text: "Só entra oferta com desconto de verdade sobre o preço da loja."
  },
  {
    icon: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 9l1.5-5h15L21 9M3 9v11a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V9M3 9h18M9 21v-6h6v6"/></svg>`,
    title: "Compra na loja oficial",
    text: "Você clica e finaliza direto na Amazon, Magalu e outras lojas oficiais."
  },
  {
    icon: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6"/></svg>`,
    title: "Ofertas atualizadas todos os dias",
    text: "Selecionamos ofertas novas diariamente e tiramos o que acabou."
  },
  {
    icon: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6"/></svg>`,
    title: "Sem cadastro para ver",
    text: "É só entrar, escolher e clicar. Nenhum formulário no caminho."
  }
];

function trustStripElement() {
  const section = document.createElement("article");
  section.className = "trust-strip";
  section.setAttribute("aria-label", "Por que comprar pelas ofertas da VASY");

  const seals = TRUST_SEALS.map(seal => `
      <div class="trust-seal">
        <div class="trust-seal-icon">${seal.icon}</div>
        <h4>${seal.title}</h4>
        <p>${seal.text}</p>
      </div>`).join("");

  section.innerHTML = `
    <span class="trust-kicker">✦ Por que a VASY</span>
    <h3>Oferta boa de verdade, <em>sem pegadinha</em></h3>
    <div class="trust-seals">${seals}
    </div>
  `;
  return section;
}

/* =========================================================
   FILTROS E ORDENAÇÃO
========================================================= */

function applyFilters() {
  const query = state.query.trim().toLocaleLowerCase("pt-BR");
  let list = state.products.filter(isValidProduct);

  // As ofertas do hero (top 3, os imperdíveis) CONTINUAM na
  // grade principal: o hero é destaque, não substitui o card.
  // Elas aparecem como qualquer super oferta (selo OFERTA
  // IMPERDÍVEL e borda dourada quando 60%+). A deduplicação
  // semântica da vitrine (state.products) segue valendo: o
  // mesmo produto anunciado duas vezes na mesma loja entra
  // uma vez só, no hero e na grade.

  if (state.nicheFilter) {
    list = list.filter(product =>
      state.nicheFilter.categorySet.has(normalizeCategoryName(product.category))
    );
  } else if (state.category !== "Todas") {
    list = list.filter(product => product.category === state.category);
  }

  // Com o banner visível, os 3 produtos dele não repetem na grade.
  // Filtrando o nicho (banner oculto), eles voltam para a grade.
  if (state.nicheBanner && isNicheBannerContext()) {
    list = list.filter(product => !isSameAsAny(product, state.nicheBanner.items, { crossStore: true }));
  }

  if (state.marketplace !== "Todos") {
    list = list.filter(product => getMarketplaceCanonicalName(product.marketplace) === state.marketplace);
  }

  if (query) {
    list = list.filter(product => {
      const haystack = [product.title, product.category, product.marketplace, getMarketplaceCanonicalName(product.marketplace)].join(" ").toLocaleLowerCase("pt-BR");
      return haystack.includes(query);
    });
  }

  list.sort((a, b) => {
    if (state.sort === "discount") return Number(b.discount || 0) - Number(a.discount || 0);
    if (state.sort === "price-asc") return Number(a.price || 0) - Number(b.price || 0);
    if (state.sort === "price-desc") return Number(b.price || 0) - Number(a.price || 0);
    return Number(a._randomOrder || 0) - Number(b._randomOrder || 0);
  });

  state.filtered = list;
  syncFilterUI();
  renderGrid();
}

function syncFilterUI() {
  if (els.nicheChip) {
    if (state.nicheFilter) {
      els.nicheChip.hidden = false;
      els.nicheChip.style.setProperty("--niche", state.nicheFilter.color);
      els.nicheChip.style.setProperty("--niche-ink", state.nicheFilter.ink);
      els.nicheChipLabel.textContent = `Filtro: ${state.nicheFilter.label}`;
    } else {
      els.nicheChip.hidden = true;
    }
  }
  els.sortSelect.value = state.sort;
  els.marketplaceSelect.value = state.marketplace;
  $$(".quick-filter").forEach(button => {
    button.classList.toggle("active", button.dataset.sort === state.sort);
  });
}

function renderGrid() {
  els.grid.innerHTML = "";
  const products = state.filtered;

  if (products.length === 0) {
    els.resultCount.textContent = "0 ofertas encontradas";
    els.emptyState.hidden = false;
    return;
  }

  els.emptyState.hidden = true;

  // Quebras da sequência, só na vitrine sem filtro/busca e sem
  // substituir nenhum produto da grade. Posições adaptativas
  // ao tamanho real da grade, mantendo a ordem e um respiro
  // mínimo entre quebras, sem bloco órfão no fim:
  // 1) banner de nicho depois dos 8 primeiros cards
  //    (grade com pelo menos 4; em grade curta, entra no fim);
  // 2) convite do WhatsApp depois de 16 cards
  //    (só com 17+ produtos, para sobrar card depois dele);
  // 3) faixa de confiança depois de 24 cards com 25+ produtos;
  //    em grade de 21 a 24, entra depois de 20 cards (respiro
  //    menor após o WhatsApp, ainda com card depois dela);
  //    com 20 ou menos ela não aparece, para não colar no
  //    convite nem fechar a grade.
  // Nas telas menores mantemos as mesmas contagens de cards.
  const showBanner = Boolean(state.nicheBanner) && isNicheBannerContext() && products.length >= 4;
  const bannerIndex = showBanner ? Math.min(8, products.length) : -1;
  const showWhatsappInvite = isNicheBannerContext() && products.length >= 17;
  const whatsappIndex = showWhatsappInvite ? 16 : -1;
  const trustIndex = !isNicheBannerContext() ? -1
    : products.length >= 25 ? 24
    : products.length >= 21 ? 20
    : -1;

  products.forEach((product, index) => {
    if (index === bannerIndex) {
      els.grid.appendChild(nicheBannerElement());
    }
    if (index === whatsappIndex) {
      els.grid.appendChild(whatsappInviteElement());
    }
    if (index === trustIndex) {
      els.grid.appendChild(trustStripElement());
    }
    els.grid.appendChild(productCard(product));
  });
  if (bannerIndex === products.length) {
    els.grid.appendChild(nicheBannerElement());
  }

  const total = products.length;
  els.resultCount.textContent = state.nicheFilter
    ? `${total} ${total === 1 ? "oferta" : "ofertas"} de ${state.nicheFilter.label}`
    : `${total} ${total === 1 ? "oferta encontrada" : "ofertas encontradas"}`;
}

/* =========================================================
   HERO V3 — 3 CARDS DE VIDRO EM ARCO
   Ofertas hero ativas exportadas no data/produtos.json quando o
   campo existir; senão, as melhores ofertas atuais da vitrine.
   Estatísticas calculadas dos dados; sem dado, o bloco some.
========================================================= */

function heroCard(product, position, isTopDiscount) {
  const discount = Math.round(Number(product.discount || 0));
  const oldPrice = Number(product.old_price || 0);
  const price = Number(product.price || 0);
  const marketplaceName = getMarketplaceCanonicalName(product.marketplace);
  /* Selo pequeno e verdadeiro: maior desconto do trio, preço
     antigo comprovado no anúncio ou oferta verificada. Nada de
     frete, avaliação ou "mais vendido" inventados. */
  const seal = isTopDiscount
    ? "🔥 Mais desconto"
    : oldPrice > price
      ? "✓ Comprovado"
      : "✓ Oferta verificada";

  const card = document.createElement("a");
  card.className = `hero-v3-card hero-v3-card-${position}`;
  card.href = product.affiliate_url;
  card.target = "_blank";
  card.rel = "noopener sponsored";
  card.innerHTML = `
    <span class="hero-v3-card-media">
      <img src="${escapeAttribute(product.image_url)}" alt="${escapeAttribute(product.title)}" loading="lazy">
    </span>
    ${discount > 0 ? `<span class="hero-v3-off">-${discount}%</span>` : ""}
    <span class="hero-v3-card-body">
      ${product.category ? `<span class="hero-v3-card-cat">${escapeHTML(product.category)}</span>` : ""}
      <span class="hero-v3-card-title">${escapeHTML(cleanTitle(product.title, 90))}</span>
      <span class="hero-v3-meta">${escapeHTML(marketplaceName)}</span>
      ${oldPrice > price ? `<span class="hero-v3-old"><s>${formatBRL(oldPrice)}</s></span>` : ""}
      <span class="hero-v3-price-row">
        <strong class="hero-v3-price">${formatBRL(price)}</strong>
        <span class="hero-v3-plus" aria-hidden="true"></span>
      </span>
      <span class="hero-v3-seal">${seal}</span>
    </span>
  `;
  return card;
}

/* Marcação de hero exportada junto do produto, quando existir.
   Aceita os nomes prováveis do campo e valores booleanos/texto;
   "hero_ativo: false" (ou inativo) tira a oferta do hero. */
const HERO_FLAG_FIELDS = [
  "hero_ativo", "hero_active", "is_hero", "hero", "destaque_hero",
  "hero_destaque", "em_destaque_hero", "hero_featured", "featured_hero"
];

function heroFlagValue(product) {
  for (const field of HERO_FLAG_FIELDS) {
    if (product && Object.prototype.hasOwnProperty.call(product, field)) {
      let value = product[field];
      if (value && typeof value === "object") {
        value = value.ativo ?? value.active ?? value.enabled ?? true;
      }
      if (value === true || value === 1) return true;
      if (typeof value === "string" && ["true", "1", "sim", "ativo", "active"].includes(value.trim().toLowerCase())) return true;
      return false;
    }
  }
  return null;
}

function heroOrderValue(product) {
  const raw = product?.hero_rank ?? product?.hero_ordem ?? product?.hero_order ?? product?.hero_position ?? product?.hero_posicao;
  const number = Number(raw);
  return Number.isFinite(number) ? number : Infinity;
}

function buildHero() {
  const valid = state.products.filter(isValidProduct);
  const usable = product =>
    Number(product.discount || 0) > 0 &&
    Number(product.discount || 0) <= 85 &&
    Number(product.price || 0) > 0 &&
    safeText(product.affiliate_url).trim() &&
    safeText(product.image_url).trim() &&
    safeText(product.title).trim();
  const byDiscount = (a, b) =>
    Number(b.discount || 0) - Number(a.discount || 0) ||
    Number(b.score || 0) - Number(a.score || 0);

  /* 1) Ofertas hero ativas exportadas: lista própria no JSON ou
        campo de marcação no produto. 2) Fallback: melhores
        ofertas atuais da vitrine. Sem repetir o mesmo produto. */
  let heroItems = [];
  if (state.heroExport.length) {
    // A lista exportada pode trazer o produto inteiro ou só uma
    // referência (URL/título/id): resolvemos contra a vitrine.
    const resolved = state.heroExport.map(entry => {
      if (entry && typeof entry === "object" && usable(entry)) return entry;
      const ref = typeof entry === "string" ? entry
        : safeText(entry?.affiliate_url || entry?.url || entry?.title || entry?.id).trim();
      return valid.find(product =>
        safeText(product.affiliate_url).trim() === ref ||
        safeText(product.title).trim() === ref ||
        safeText(product.id).trim() === ref
      ) || entry;
    });
    heroItems = dedupeProducts(
      resolved.filter(product => product && isValidProduct(product) && usable(product) && heroFlagValue(product) !== false),
      { crossStore: true }
    );
  }
  if (heroItems.length < 3) {
    const flagged = valid
      .filter(product => usable(product) && heroFlagValue(product) === true)
      .sort((a, b) => heroOrderValue(a) - heroOrderValue(b) || byDiscount(a, b));
    heroItems = dedupeProducts([...heroItems, ...flagged], { crossStore: true });
  }
  if (heroItems.length < 3) {
    const fallback = dedupeProducts(
      [...valid].filter(product => usable(product) && heroFlagValue(product) !== false).sort(byDiscount),
      { crossStore: true }
    );
    heroItems = dedupeProducts([...heroItems, ...fallback], { crossStore: true });
  }
  const topDeals = heroItems.slice(0, 3);
  state.heroItems = topDeals;

  els.heroTop3.innerHTML = "";
  if (topDeals.length) {
    const topDiscount = Math.max(...topDeals.map(product => Number(product.discount || 0)));
    const topIndex = topDeals.findIndex(product => Number(product.discount || 0) === topDiscount);
    topDeals.forEach((product, index) =>
      els.heroTop3.appendChild(
        heroCard(product, index + 1, index === topIndex && topDiscount > 0)
      )
    );
  } else {
    els.heroTop3.innerHTML = `<p class="hero-v3-loading">Nenhuma oferta em destaque no momento.</p>`;
  }

  // Marquee com as categorias reais presentes na vitrine.
  const categories = [...new Set(valid.map(product => safeText(product.category).trim()).filter(Boolean))];
  if (categories.length) {
    const items = categories.map(category => `<span>⚡ ${escapeHTML(category)}</span>`);
    if (valid.some(product => Number(product.discount || 0) >= 60)) {
      items.push(`<span>🏆 Super ofertas a partir de 60% OFF</span>`);
    }
    const track = items.join("");
    els.heroMarqueeTrack.innerHTML = track + track;
    els.heroMarquee.hidden = false;
  } else {
    els.heroMarquee.hidden = true;
  }
}

/* =========================================================
   EVENTOS DA PÁGINA
========================================================= */

function clearAll() {
  state.category = "Todas";
  state.nicheFilter = null;
  state.marketplace = "Todos";
  state.query = "";
  state.sort = "random";
  els.searchInput.value = "";
  els.mobileSearchInput.value = "";
  buildCategories();
  buildMarketplaceFilter();
  applyFilters();
}

function handleSearchSubmit(event, input) {
  event.preventDefault();
  state.query = input.value;
  els.searchInput.value = state.query;
  els.mobileSearchInput.value = state.query;
  applyFilters();
  document.querySelector("#ofertas").scrollIntoView({ behavior: "smooth" });
}

els.searchForm.addEventListener("submit", event => handleSearchSubmit(event, els.searchInput));
els.mobileSearchForm.addEventListener("submit", event => handleSearchSubmit(event, els.mobileSearchInput));

els.searchInput.addEventListener("input", () => {
  state.query = els.searchInput.value;
  els.mobileSearchInput.value = state.query;
  applyFilters();
});
els.mobileSearchInput.addEventListener("input", () => {
  state.query = els.mobileSearchInput.value;
  els.searchInput.value = state.query;
  applyFilters();
});

els.sortSelect.addEventListener("change", () => {
  state.sort = els.sortSelect.value;
  applyFilters();
});

$$(".quick-filter").forEach(button => {
  button.addEventListener("click", () => {
    state.sort = button.dataset.sort;
    applyFilters();
  });
});

if (els.categorySelect) {
  els.categorySelect.addEventListener("change", () => {
    state.category = els.categorySelect.value;
    state.nicheFilter = null;
    buildCategories();
    applyFilters();
    document.querySelector("#ofertas").scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

els.marketplaceSelect.addEventListener("change", () => {
  state.marketplace = els.marketplaceSelect.value;
  applyFilters();
});

$("#clearFilters").addEventListener("click", clearAll);
if (els.nicheChipClear) {
  els.nicheChipClear.addEventListener("click", () => {
    state.nicheFilter = null;
    applyFilters();
  });
}
$("#resetSearch").addEventListener("click", clearAll);

els.menuButton.addEventListener("click", () => {
  const open = els.mainNav.classList.toggle("open");
  els.menuButton.setAttribute("aria-expanded", String(open));
});

els.mainNav.addEventListener("click", event => {
  if (event.target.matches("a")) {
    els.mainNav.classList.remove("open");
    els.menuButton.setAttribute("aria-expanded", "false");
  }
});

$("#year").textContent = new Date().getFullYear();

/* =========================================================
   INICIALIZAÇÃO
========================================================= */
loadProducts()
  .then(payload => {
    const { products, hero } = normalizeProductsPayload(payload);
    state.heroExport = hero;

    // Vitrine deduplicada na exibição: o mesmo produto anunciado
    // duas vezes na mesma loja (outro título/foto igual) aparece
    // uma vez só, valendo a melhor oferta. Em lojas diferentes,
    // as duas opções continuam na grade.
    state.products = dedupeProducts(products.map(product => ({
      ...product,
      _randomOrder: Math.random()
    })));

    buildCategories();
    buildMarketplaceFilter();
    buildHero();
    buildNicheBanner();
    applyFilters();

    // ========================================================
    // 🎯 RADAR DE LINK INTELIGENTE (Busca Automática)
    // ========================================================
    const urlParams = new URLSearchParams(window.location.search);
    const termoBusca = urlParams.get('busca');

    if (termoBusca) {
        els.searchInput.value = termoBusca;
        state.query = termoBusca;
        applyFilters();
        setTimeout(() => {
            document.querySelector("#ofertas").scrollIntoView({ behavior: "smooth", block: "start" });
        }, 400);
    }
  })
  .catch(error => {
      console.error("Erro ao carregar os produtos:", error);
      if (els.heroTop3) {
        els.heroTop3.innerHTML = `<p class="hero-v3-loading">Não foi possível carregar as ofertas agora. Tente recarregar a página.</p>`;
      }
      if (els.resultCount) {
        els.resultCount.textContent = "Não foi possível carregar as ofertas.";
      }
  });