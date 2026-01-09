/**
 * 🎵 ALGORITMO DE DEDUPLICACIÓN INTELIGENTE
 * 
 * Detecta y elimina canciones duplicadas/muy similares basándose en:
 * - Normalización de títulos (quitar tags, versiones, etc.)
 * - Extracción de artista principal
 * - Similitud de texto (Levenshtein simplificado)
 * - Priorización por calidad de fuente
 */

// Patrones comunes a remover de títulos
const PATTERNS_TO_REMOVE = [
  // Tags de video oficiales
  /\s*\(?\s*official\s*(music\s*)?(video|audio|lyric\s*video|visualizer)?\s*\)?/gi,
  /\s*\[?\s*official\s*(music\s*)?(video|audio|lyric\s*video|visualizer)?\s*\]?/gi,
  
  // Lyrics/Letra
  /\s*\(?\s*(lyrics?|letra|sub\s*(español|esp|spanish)?)\s*\)?/gi,
  /\s*\[?\s*(lyrics?|letra|sub\s*(español|esp|spanish)?)\s*\]?/gi,
  
  // Audio/Video tags
  /\s*\(?\s*(audio|video|hd|hq|4k|1080p|720p)\s*\)?/gi,
  /\s*\[?\s*(audio|video|hd|hq|4k|1080p|720p)\s*\]?/gi,
  
  // Live/En vivo
  /\s*\(?\s*(live|en\s*vivo|directo|acoustic|acústico)\s*\)?/gi,
  /\s*\[?\s*(live|en\s*vivo|directo|acoustic|acústico)\s*\]?/gi,
  
  // Remix/Cover (mantener pero normalizar)
  /\s*\(?\s*(remix|cover|version|versión)\s*(de\s+\w+)?\s*\)?/gi,
  
  // Featuring variations
  /\s*\(?\s*(feat\.?|ft\.?|featuring|con)\s+[^)]+\)?/gi,
  
  // Year tags
  /\s*\(?\s*(19|20)\d{2}\s*\)?/gi,
  
  // Extended/Radio edit
  /\s*\(?\s*(extended|radio\s*edit|original\s*mix|club\s*mix)\s*\)?/gi,
  
  // Topic channels
  /\s*-\s*topic$/gi,
  
  // Remastered
  /\s*\(?\s*(remaster(ed)?|remasterizado)\s*\d*\s*\)?/gi,
  
  // Slowed/Speed variations
  /\s*\(?\s*(slowed|sped\s*up|reverb|8d\s*audio)\s*\)?/gi
];

// Patrones para extraer artista del título
const ARTIST_SEPARATOR_PATTERNS = [
  /^(.+?)\s*[-–—]\s*/,      // Artista - Canción
  /^(.+?)\s*[|]\s*/,         // Artista | Canción  
  /^(.+?)\s*[:]\s*/,         // Artista: Canción
  /^(.+?)\s*[·]\s*/          // Artista · Canción
];

/**
 * Normaliza un título de canción para comparación
 */
function normalizeTitle(title) {
  if (!title) return '';
  
  let normalized = title.toLowerCase().trim();
  
  // Aplicar todos los patrones de limpieza
  for (const pattern of PATTERNS_TO_REMOVE) {
    normalized = normalized.replace(pattern, '');
  }
  
  // Normalizar espacios y caracteres especiales
  normalized = normalized
    .replace(/['']/g, "'")
    .replace(/[""]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/[^\w\sáéíóúñü']/gi, '')
    .trim();
  
  return normalized;
}

/**
 * Extrae el nombre del artista principal
 */
function normalizeArtist(channelTitle) {
  if (!channelTitle) return '';
  
  let artist = channelTitle.toLowerCase().trim();
  
  // Remover " - Topic" de canales oficiales
  artist = artist.replace(/\s*-\s*topic$/gi, '');
  
  // Remover "VEVO" suffix
  artist = artist.replace(/vevo$/gi, '').trim();
  
  // Remover "Official" 
  artist = artist.replace(/\s*official$/gi, '').trim();
  
  return artist;
}

/**
 * Extrae el título de la canción sin el artista
 */
function extractSongTitle(fullTitle, channelTitle) {
  if (!fullTitle) return '';
  
  let songTitle = fullTitle;
  
  // Intentar remover el artista del inicio del título
  const artistVariations = [
    channelTitle,
    channelTitle?.replace(/\s*-\s*topic$/gi, ''),
    channelTitle?.replace(/vevo$/gi, ''),
  ].filter(Boolean);
  
  for (const artist of artistVariations) {
    if (!artist) continue;
    // Remover "Artista - " del inicio
    const pattern = new RegExp(`^${escapeRegex(artist)}\\s*[-–—|:]\\s*`, 'i');
    songTitle = songTitle.replace(pattern, '');
  }
  
  return normalizeTitle(songTitle);
}

/**
 * Escapa caracteres especiales de regex
 */
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Calcula similitud entre dos strings (0-1)
 * Usando coeficiente de Sørensen-Dice (más rápido que Levenshtein)
 */
function calculateSimilarity(str1, str2) {
  if (!str1 || !str2) return 0;
  if (str1 === str2) return 1;
  
  // Crear bigramas
  const bigrams1 = new Set();
  const bigrams2 = new Set();
  
  for (let i = 0; i < str1.length - 1; i++) {
    bigrams1.add(str1.substring(i, i + 2));
  }
  
  for (let i = 0; i < str2.length - 1; i++) {
    bigrams2.add(str2.substring(i, i + 2));
  }
  
  // Calcular intersección
  let intersection = 0;
  for (const bigram of bigrams1) {
    if (bigrams2.has(bigram)) intersection++;
  }
  
  return (2 * intersection) / (bigrams1.size + bigrams2.size);
}

/**
 * Calcula un score de calidad para priorizar versiones
 */
function calculateQualityScore(track) {
  let score = 0;
  const title = track.snippet?.title?.toLowerCase() || '';
  const channelTitle = track.snippet?.channelTitle?.toLowerCase() || '';
  
  // Priorizar canales oficiales (Topic = YouTube Music official)
  if (channelTitle.includes('- topic')) score += 50;
  if (channelTitle.includes('vevo')) score += 40;
  if (channelTitle.includes('official')) score += 30;
  
  // Priorizar "Official Audio" sobre otros
  if (title.includes('official audio')) score += 25;
  if (title.includes('official music video')) score += 20;
  if (title.includes('official video')) score += 15;
  
  // Penalizar versiones alternativas
  if (title.includes('cover')) score -= 30;
  if (title.includes('karaoke')) score -= 40;
  if (title.includes('instrumental')) score -= 20;
  if (title.includes('slowed')) score -= 25;
  if (title.includes('sped up')) score -= 25;
  if (title.includes('8d')) score -= 20;
  if (title.includes('reverb')) score -= 20;
  if (title.includes('live')) score -= 10;
  if (title.includes('acoustic')) score -= 5;
  if (title.includes('remix')) score -= 5;
  
  // Penalizar canales sospechosos
  if (channelTitle.includes('lyrics') && !channelTitle.includes('- topic')) score -= 15;
  if (channelTitle.match(/\d{4}/)) score -= 10; // Canales con años
  
  // Bonus por duración razonable (si está disponible)
  const duration = track.contentDetails?.duration;
  if (duration) {
    const seconds = parseDuration(duration);
    // Canciones típicas: 2-6 minutos
    if (seconds >= 120 && seconds <= 360) score += 10;
    // Muy cortas o muy largas son sospechosas
    if (seconds < 60) score -= 20;
    if (seconds > 600) score -= 15;
  }
  
  return score;
}

/**
 * Parsea duración ISO 8601 a segundos
 */
function parseDuration(duration) {
  if (!duration) return 0;
  const match = duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return 0;
  const hours = parseInt(match[1]) || 0;
  const minutes = parseInt(match[2]) || 0;
  const seconds = parseInt(match[3]) || 0;
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Genera una clave de agrupación para una canción
 */
function generateGroupKey(track) {
  const title = extractSongTitle(track.snippet?.title, track.snippet?.channelTitle);
  const artist = normalizeArtist(track.snippet?.channelTitle);
  
  // Clave basada en los primeros N caracteres significativos
  const titleKey = title.substring(0, 30).replace(/\s/g, '');
  const artistKey = artist.substring(0, 15).replace(/\s/g, '');
  
  return `${artistKey}:${titleKey}`;
}

/**
 * 🎯 FUNCIÓN PRINCIPAL DE DEDUPLICACIÓN
 * 
 * @param {Array} tracks - Lista de canciones a deduplicar
 * @param {Object} options - Opciones de configuración
 * @returns {Array} - Lista deduplicada
 */
function deduplicateTracks(tracks, options = {}) {
  const {
    similarityThreshold = 0.75,  // Umbral de similitud (0-1)
    preferOfficial = true,       // Preferir versiones oficiales
    maxPerArtist = null,         // Límite por artista (null = sin límite)
    excludeIds = new Set(),      // IDs a excluir
    debug = false
  } = options;
  
  if (!tracks || tracks.length === 0) return [];
  
  // Paso 1: Filtrar por IDs excluidos
  let filtered = tracks.filter(track => {
    const id = track.id?.videoId || track.id;
    return !excludeIds.has(id);
  });
  
  if (debug) console.log(`[Dedup] Después de excluir IDs: ${filtered.length}/${tracks.length}`);
  
  // Paso 2: Agrupar canciones similares
  const groups = new Map(); // groupKey -> [tracks]
  const processed = new Set();
  
  for (const track of filtered) {
    const id = track.id?.videoId || track.id;
    if (processed.has(id)) continue;
    
    const key = generateGroupKey(track);
    const normalizedTitle = extractSongTitle(track.snippet?.title, track.snippet?.channelTitle);
    
    // Buscar grupo existente similar
    let foundGroup = null;
    
    for (const [existingKey, group] of groups.entries()) {
      if (group.length === 0) continue;
      
      const existingTrack = group[0];
      const existingTitle = extractSongTitle(existingTrack.snippet?.title, existingTrack.snippet?.channelTitle);
      const existingArtist = normalizeArtist(existingTrack.snippet?.channelTitle);
      const currentArtist = normalizeArtist(track.snippet?.channelTitle);
      
      // Comparar artistas primero
      const artistSimilarity = calculateSimilarity(existingArtist, currentArtist);
      
      // Si el artista es similar, comparar títulos
      if (artistSimilarity > 0.6) {
        const titleSimilarity = calculateSimilarity(existingTitle, normalizedTitle);
        
        if (titleSimilarity >= similarityThreshold) {
          foundGroup = existingKey;
          if (debug) {
            console.log(`[Dedup] Agrupando: "${track.snippet?.title}" con "${existingTrack.snippet?.title}" (sim: ${titleSimilarity.toFixed(2)})`);
          }
          break;
        }
      }
    }
    
    if (foundGroup) {
      groups.get(foundGroup).push(track);
    } else {
      groups.set(key, [track]);
    }
    
    processed.add(id);
  }
  
  if (debug) console.log(`[Dedup] Grupos encontrados: ${groups.size}`);
  
  // Paso 3: Seleccionar la mejor versión de cada grupo
  const results = [];
  const artistCount = new Map(); // Para limitar por artista
  
  for (const [key, group] of groups.entries()) {
    // Ordenar por calidad
    if (preferOfficial) {
      group.sort((a, b) => calculateQualityScore(b) - calculateQualityScore(a));
    }
    
    const best = group[0];
    const artist = normalizeArtist(best.snippet?.channelTitle);
    
    // Verificar límite por artista
    if (maxPerArtist !== null) {
      const count = artistCount.get(artist) || 0;
      if (count >= maxPerArtist) continue;
      artistCount.set(artist, count + 1);
    }
    
    results.push(best);
    
    if (debug && group.length > 1) {
      console.log(`[Dedup] Grupo "${key}": ${group.length} versiones, seleccionada: "${best.snippet?.title}"`);
    }
  }
  
  if (debug) console.log(`[Dedup] Resultado final: ${results.length} canciones únicas`);
  
  return results;
}

/**
 * Deduplicación rápida solo por ID
 */
function deduplicateById(tracks) {
  const seen = new Set();
  return tracks.filter(track => {
    const id = track.id?.videoId || track.id;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * Verifica si una canción es probablemente duplicada de otra
 */
function isDuplicate(track1, track2, threshold = 0.75) {
  const title1 = extractSongTitle(track1.snippet?.title, track1.snippet?.channelTitle);
  const title2 = extractSongTitle(track2.snippet?.title, track2.snippet?.channelTitle);
  const artist1 = normalizeArtist(track1.snippet?.channelTitle);
  const artist2 = normalizeArtist(track2.snippet?.channelTitle);
  
  const artistSim = calculateSimilarity(artist1, artist2);
  if (artistSim < 0.6) return false;
  
  const titleSim = calculateSimilarity(title1, title2);
  return titleSim >= threshold;
}

module.exports = {
  deduplicateTracks,
  deduplicateById,
  isDuplicate,
  normalizeTitle,
  normalizeArtist,
  extractSongTitle,
  calculateSimilarity,
  calculateQualityScore
};
