// Imagem de satélite do mapa de lotes.
// google_chave: chave da Map Tiles API do Google (conta Google Cloud da SKL).
//   Vazia = usa só a imagem gratuita da Esri (como sempre foi).
//   A chave fica visível no navegador de qualquer jeito (é assim que o Google
//   funciona no site): a proteção é no painel do Google Cloud — restringir a
//   chave à "Map Tiles API", aos endereços dos links da Acquaville e pôr um
//   limite diário de pedidos.
// O MESMO arquivo vai na Central e no Corretor (link, programa Windows e APK).
window.SKL_SATELITE_CONFIG = {
  google_chave: "AIzaSyDs5yzVi-e38LUdScGnb3aPK_Vn3OeO89g", // projeto Google Cloud "SKL Mapas" (conta yurileal.geo), chave "Satelite mapa Acquaville"
  idioma: "pt-BR",
  regiao: "BR"
};
