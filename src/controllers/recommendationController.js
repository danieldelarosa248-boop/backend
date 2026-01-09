import axios from 'axios';
import { LRUCache } from 'lru-cache';
import { getApiKeyManager } from '../utils/apiKeyManager.js';
import { deduplicateTracks, deduplicateById } from '../utils/deduplication.js';

const YOUTUBE_API_BASE = 'https://www.googleapis.com/youtube/v3';

// Cache específico para recomendaciones (más tiempo porque cambian menos)
const recommendationCache = new LRUCache({
  max: 200,
  ttl: 1000 * 60 * 60, // 1 hora TTL
  updateAgeOnGet: true
});

const getCurrentApiKey = () => {
  return getApiKeyManager().getCurrentKey();
};

const markRequestSuccess = () => {
  getApiKeyManager().resetCurrentKeyErrors();
};

// Helper para hacer requests con rotación de keys
const makeApiRequest = async (url, params = {}) => {
  const apiKey = getCurrentApiKey();
  try {
    const response = await axios.get(url, { params: { ...params, key: apiKey } });
    markRequestSuccess();
    return response;
  } catch (error) {
    const statusCode = error.response?.status;
    if (statusCode === 429 || statusCode === 403) {
      getApiKeyManager().handleApiError(error);
    }
    throw error;
  }
};

// Helper para cache
const getCachedOrFetch = async (cacheKey, fetchFunction) => {
  const cached = recommendationCache.get(cacheKey);
  if (cached) {
    console.log(`✅ Recommendation Cache HIT: ${cacheKey}`);
    return cached;
  }
  
  console.log(`❌ Recommendation Cache MISS: ${cacheKey}`);
  const data = await fetchFunction();
  recommendationCache.set(cacheKey, data);
  return data;
};

/**
 * Obtener más canciones del mismo artista/canal
 * GET /api/recommendations/artist/:channelId
 */
export const getMoreFromArtist = async (req, res) => {
  try {
    const { channelId } = req.params;
    const { maxResults = 10, excludeVideoId } = req.query;

    if (!channelId) {
      return res.status(400).json({ error: 'channelId is required' });
    }

    const cacheKey = `artist:${channelId}:${maxResults}`;
    
    const result = await getCachedOrFetch(cacheKey, async () => {
      // Buscar videos del canal ordenados por popularidad
      const searchResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/search`, {
        part: 'snippet',
        channelId: channelId,
        type: 'video',
        order: 'viewCount', // Más populares primero
        maxResults: parseInt(maxResults) + 5, // Pedir más por si hay que filtrar
        videoCategoryId: '10' // Música
      });

      const videoIds = searchResponse.data.items
        .map(item => item.id.videoId)
        .filter(Boolean)
        .join(',');

      if (!videoIds) {
        return { items: [], channelTitle: '' };
      }

      // Obtener detalles (duración, estadísticas)
      const detailsResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/videos`, {
        part: 'contentDetails,statistics,status',
        id: videoIds
      });

      // Combinar y filtrar
      const detailedItems = searchResponse.data.items
        .map(item => {
          const details = detailsResponse.data.items.find(d => d.id === item.id.videoId);
          if (!details) return null;
          
          // Filtrar no embeddables
          if (details.status?.embeddable === false) return null;
          
          // Filtrar Shorts (duración < 61s)
          const duration = details.contentDetails?.duration || '';
          const isShort = duration.includes('PT') && 
                         !duration.includes('M') && 
                         (duration.match(/(\d+)S/) || [0, 0])[1] < 61;
          if (isShort) return null;

          return {
            ...item,
            contentDetails: details.contentDetails,
            statistics: details.statistics,
            status: details.status
          };
        })
        .filter(Boolean);

      return {
        items: detailedItems,
        channelTitle: searchResponse.data.items[0]?.snippet?.channelTitle || ''
      };
    });

    // Filtrar el video actual si se especifica
    let items = result.items;
    if (excludeVideoId) {
      items = items.filter(item => item.id.videoId !== excludeVideoId);
    }

    // 🎯 Aplicar deduplicación inteligente
    items = deduplicateTracks(items, {
      similarityThreshold: 0.70,
      preferOfficial: true,
      debug: false
    });

    // Limitar al número solicitado
    items = items.slice(0, parseInt(maxResults));

    res.json({
      items,
      channelTitle: result.channelTitle,
      deduplicated: true
    });
  } catch (error) {
    console.error('Error getting more from artist:', error.response?.data || error.message);
    res.status(500).json({ 
      error: 'Error getting artist recommendations',
      details: error.response?.data?.error?.message || error.message
    });
  }
};

/**
 * Obtener artistas similares basado en búsqueda por nombre de artista
 * GET /api/recommendations/similar-artists/:channelId
 */
export const getSimilarArtists = async (req, res) => {
  try {
    const { channelId } = req.params;
    const { artistName, maxResults = 5 } = req.query;

    if (!channelId) {
      return res.status(400).json({ error: 'channelId is required' });
    }

    // Necesitamos el nombre del artista para buscar similares
    let searchArtistName = artistName;
    
    // Si no viene el nombre, obtenerlo del canal
    if (!searchArtistName) {
      try {
        const channelResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/channels`, {
          part: 'snippet',
          id: channelId
        });
        searchArtistName = channelResponse.data.items?.[0]?.snippet?.title || '';
      } catch (e) {
        console.log('Could not fetch channel name:', e.message);
      }
    }

    if (!searchArtistName) {
      return res.json({ artists: [] });
    }

    const cacheKey = `similar-artists:${channelId}:${searchArtistName}:${maxResults}`;
    
    const result = await getCachedOrFetch(cacheKey, async () => {
      // Limpiar nombre del artista
      const cleanArtistName = searchArtistName
        .replace(' - Topic', '')
        .replace('VEVO', '')
        .replace('Official', '')
        .trim();
      
      // Buscar canales similares usando el nombre del artista + "music" o género
      const searchQueries = [
        `${cleanArtistName} similar artists music`,
        `artists like ${cleanArtistName}`,
        `${cleanArtistName} type beat` // Para encontrar artistas del mismo estilo
      ];

      const allArtists = new Map();

      // Hacer búsquedas y agregar artistas únicos
      for (const query of searchQueries.slice(0, 2)) { // Solo 2 búsquedas para no gastar quota
        try {
          const searchResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/search`, {
            part: 'snippet',
            q: query,
            type: 'channel',
            maxResults: 10,
            relevanceLanguage: 'es'
          });

          for (const item of searchResponse.data.items || []) {
            const id = item.id.channelId || item.snippet?.channelId;
            if (id && id !== channelId && !allArtists.has(id)) {
              allArtists.set(id, {
                channelId: id,
                channelTitle: item.snippet?.channelTitle || item.snippet?.title,
                thumbnail: item.snippet?.thumbnails?.default?.url,
                description: item.snippet?.description
              });
            }
          }
        } catch (e) {
          console.log('Search query failed:', query, e.message);
        }
      }

      // También buscar videos del género y extraer artistas
      try {
        const videoSearchResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/search`, {
          part: 'snippet',
          q: `${cleanArtistName} music`,
          type: 'video',
          videoCategoryId: '10', // Música
          maxResults: 20
        });

        for (const item of videoSearchResponse.data.items || []) {
          const id = item.snippet?.channelId;
          const title = item.snippet?.channelTitle;
          if (id && id !== channelId && !allArtists.has(id)) {
            allArtists.set(id, {
              channelId: id,
              channelTitle: title,
              thumbnail: item.snippet?.thumbnails?.default?.url
            });
          }
        }
      } catch (e) {
        console.log('Video search failed:', e.message);
      }

      // Obtener estadísticas de los canales encontrados
      const channelIds = Array.from(allArtists.keys()).slice(0, 15).join(',');
      
      if (!channelIds) {
        return { artists: [] };
      }

      const channelsResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/channels`, {
        part: 'snippet,statistics',
        id: channelIds
      });

      // Combinar y filtrar
      const detailedArtists = [];
      for (const channel of channelsResponse.data.items || []) {
        // Filtrar canales que no parecen ser artistas musicales
        const videoCount = parseInt(channel.statistics?.videoCount || '0');
        const subscriberCount = parseInt(channel.statistics?.subscriberCount || '0');
        
        // Debe tener al menos algunos videos y suscriptores
        if (videoCount < 5 || subscriberCount < 1000) continue;

        detailedArtists.push({
          channelId: channel.id,
          channelTitle: channel.snippet?.title,
          thumbnail: channel.snippet?.thumbnails?.default?.url,
          subscriberCount: channel.statistics?.subscriberCount,
          videoCount: channel.statistics?.videoCount
        });
      }

      // Ordenar por suscriptores y tomar top
      detailedArtists.sort((a, b) => 
        parseInt(b.subscriberCount || '0') - parseInt(a.subscriberCount || '0')
      );

      return { artists: detailedArtists.slice(0, parseInt(maxResults)) };
    });

    res.json(result);
  } catch (error) {
    console.error('Error getting similar artists:', error.response?.data || error.message);
    res.status(500).json({ 
      error: 'Error getting similar artists',
      details: error.response?.data?.error?.message || error.message
    });
  }
};

/**
 * Obtener canciones para descubrir basado en el título/artista actual
 * GET /api/recommendations/discover/:videoId
 */
export const getDiscoverSongs = async (req, res) => {
  try {
    const { videoId } = req.params;
    const { maxResults = 10, excludeChannelId, songTitle, artistName } = req.query;

    if (!videoId && !songTitle) {
      return res.status(400).json({ error: 'videoId or songTitle is required' });
    }

    const cacheKey = `discover:${videoId || songTitle}:${maxResults}`;
    
    const result = await getCachedOrFetch(cacheKey, async () => {
      let searchQuery = '';
      
      // Si tenemos título de canción, usarlo para buscar similares
      if (songTitle) {
        // Limpiar el título
        const cleanTitle = songTitle
          .replace(/\(Official.*?\)/gi, '')
          .replace(/\(Lyric.*?\)/gi, '')
          .replace(/\(Audio.*?\)/gi, '')
          .replace(/\[.*?\]/g, '')
          .replace(/ft\.|feat\./gi, '')
          .trim();
        
        // Extraer palabras clave del título
        const keywords = cleanTitle.split(/\s+/).slice(0, 3).join(' ');
        searchQuery = `${keywords} music`;
      } else if (artistName) {
        searchQuery = `${artistName.replace(' - Topic', '')} music mix`;
      } else {
        // Fallback: obtener info del video
        try {
          const videoResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/videos`, {
            part: 'snippet',
            id: videoId
          });
          const videoInfo = videoResponse.data.items?.[0];
          if (videoInfo) {
            const title = videoInfo.snippet?.title || '';
            const channel = videoInfo.snippet?.channelTitle?.replace(' - Topic', '') || '';
            searchQuery = `${channel} music similar`;
          }
        } catch (e) {
          console.log('Could not fetch video info:', e.message);
        }
      }

      if (!searchQuery) {
        return { items: [] };
      }

      // Buscar videos musicales similares
      const searchResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/search`, {
        part: 'snippet',
        q: searchQuery,
        type: 'video',
        videoCategoryId: '10', // Música
        maxResults: 25,
        relevanceLanguage: 'es'
      });

      let videos = searchResponse.data.items || [];
      
      // Filtrar videos del mismo canal si se especifica
      if (excludeChannelId) {
        videos = videos.filter(v => v.snippet?.channelId !== excludeChannelId);
      }

      // Filtrar el video actual
      if (videoId) {
        videos = videos.filter(v => v.id.videoId !== videoId);
      }

      const videoIds = videos
        .map(item => item.id.videoId)
        .filter(Boolean)
        .join(',');

      if (!videoIds) {
        return { items: [] };
      }

      // Obtener detalles
      const detailsResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/videos`, {
        part: 'contentDetails,statistics,status',
        id: videoIds
      });

      // Combinar y filtrar
      const detailedItems = videos
        .map(item => {
          const details = detailsResponse.data.items.find(d => d.id === item.id.videoId);
          if (!details) return null;
          
          // Filtrar no embeddables
          if (details.status?.embeddable === false) return null;
          
          // Filtrar Shorts
          const duration = details.contentDetails?.duration || '';
          const isShort = duration.includes('PT') && 
                         !duration.includes('M') && 
                         (duration.match(/(\d+)S/) || [0, 0])[1] < 61;
          if (isShort) return null;

          return {
            ...item,
            contentDetails: details.contentDetails,
            statistics: details.statistics,
            status: details.status
          };
        })
        .filter(Boolean);

      // 🎯 Aplicar deduplicación inteligente
      const uniqueItems = deduplicateTracks(detailedItems, {
        similarityThreshold: 0.75,
        preferOfficial: true,
        debug: false
      });

      return { items: uniqueItems.slice(0, parseInt(maxResults)), deduplicated: true };
    });

    res.json(result);
  } catch (error) {
    console.error('Error getting discover songs:', error.response?.data || error.message);
    res.status(500).json({ 
      error: 'Error getting discover songs',
      details: error.response?.data?.error?.message || error.message
    });
  }
};
