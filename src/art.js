// Собственные пейзажи для карт (SVG), по одному на экспедицию.
const ART = [
  // Пустыня
  `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd66b"/><stop offset="1" stop-color="#f29a2e"/></linearGradient></defs>
   <rect width="50" height="70" fill="url(#s)"/>
   <circle cx="34" cy="20" r="8" fill="#fff4c2" opacity=".9"/>
   <path d="M14 46 L24 32 L34 46Z" fill="#b8741f"/><path d="M24 32 L34 46 L27 46Z" fill="#8f5714"/>
   <path d="M0 50 Q12 40 26 48 T50 44 V70 H0Z" fill="#e0a33a"/>
   <path d="M0 58 Q18 50 32 58 T50 56 V70 H0Z" fill="#c98626"/>`,
  // Океан
  `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9fd3f5"/><stop offset="1" stop-color="#4d8fd6"/></linearGradient></defs>
   <rect width="50" height="70" fill="url(#s)"/>
   <path d="M30 22 L30 40 L42 40Z" fill="#fff"/><path d="M29 22 L29 40 L20 40Z" fill="#e8eef5"/><path d="M18 41 H44 L40 45 H22Z" fill="#6b3e22"/>
   <path d="M0 44 Q6 40 12 44 T25 44 T38 44 T50 44 V70 H0Z" fill="#2a66b8"/>
   <path d="M0 52 Q6 48 12 52 T25 52 T38 52 T50 52 V70 H0Z" fill="#1d4f94"/>
   <path d="M0 61 Q6 57 12 61 T25 61 T38 61 T50 61 V70 H0Z" fill="#143a70"/>`,
  // Вершины
  `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f8fb"/><stop offset="1" stop-color="#c9d6e0"/></linearGradient></defs>
   <rect width="50" height="70" fill="url(#s)"/>
   <path d="M-4 60 L16 26 L28 46 L36 34 L54 60Z" fill="#8396a6"/>
   <path d="M16 26 L22 36 L19 35 L16 39 L13 35 L10 36Z" fill="#fff"/>
   <path d="M36 34 L41 41 L38 40 L36 43 L33 40 L31 41Z" fill="#fff"/>
   <path d="M0 62 Q14 54 26 60 T50 58 V70 H0Z" fill="#eef3f7"/>`,
  // Джунгли
  `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#bfe59a"/><stop offset="1" stop-color="#4f9a3e"/></linearGradient></defs>
   <rect width="50" height="70" fill="url(#s)"/>
   <path d="M14 50 H36 V46 H33 V42 H30 V38 H20 V42 H17 V46 H14Z" fill="#7d7a5a"/><rect x="23" y="34" width="4" height="4" fill="#5f5c43"/>
   <path d="M0 0 Q14 10 6 26 Q2 14 0 12Z" fill="#2f7a33"/><path d="M50 4 Q34 12 42 28 Q46 16 50 14Z" fill="#2f7a33"/>
   <path d="M0 52 Q10 44 20 52 Q30 46 40 52 Q46 48 50 50 V70 H0Z" fill="#2e7d32"/>
   <path d="M0 60 Q12 54 24 60 T50 60 V70 H0Z" fill="#1f5e24"/>`,
  // Вулкан
  `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff9a5c"/><stop offset="1" stop-color="#9c2a20"/></linearGradient></defs>
   <rect width="50" height="70" fill="url(#s)"/>
   <circle cx="22" cy="16" r="6" fill="#6b5a55" opacity=".55"/><circle cx="29" cy="11" r="7" fill="#6b5a55" opacity=".45"/>
   <path d="M2 64 L20 28 H30 L48 64Z" fill="#3d2420"/>
   <path d="M22 28 H28 L26 38 L30 48 L25 44 L21 54 L22 40Z" fill="#ffb03a"/>
   <path d="M0 64 Q14 58 26 64 T50 62 V70 H0Z" fill="#2a1714"/>`,
];

export function injectCardArt(routes) {
  let css = '';
  ART.forEach((body, i) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 70" preserveAspectRatio="xMidYMid slice">${body}</svg>`;
    css += `.art-${i}{background-image:url("data:image/svg+xml,${encodeURIComponent(svg)}")}\n`;
    css += `.r-${i}{--c:${routes[i].color};--ink:${routes[i].ink}}\n`;
  });
  const st = document.createElement('style');
  st.textContent = css;
  document.head.append(st);
}
