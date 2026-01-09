import axios from 'axios';
import { LRUCache } from 'lru-cache';
import { getApiKeyManager } from '../utils/apiKeyManager.js';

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

    // Limitar al número solicitado
    items = items.slice(0, parseInt(maxResults));

    res.json({
      items,
      channelTitle: result.channelTitle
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
 * Obtener artistas similares basado en videos relacionados
 * GET /api/recommendations/similar-artists/:channelId
 */
export const getSimilarArtists = async (req, res) => {
  try {
    const { channelId } = req.params;
    const { videoId, maxResults = 5 } = req.query;

    if (!channelId && !videoId) {
      return res.status(400).json({ error: 'channelId or videoId is required' });
    }

    const cacheKey = `similar-artists:${channelId || videoId}:${maxResults}`;
    
    const result = await getCachedOrFetch(cacheKey, async () => {
      let relatedVideos = [];

      // Si tenemos videoId, obtener videos relacionados
      if (videoId) {
        const relatedResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/search`, {
          part: 'snippet',
          relatedToVideoId: videoId,
          type: 'video',
          maxResults: 50 // Pedir muchos para tener variedad de artistas
        });
        relatedVideos = relatedResponse.data.items || [];
      }

      // Contar frecuencia de cada canal (artista)
      const artistCount = {};
      for (const video of relatedVideos) {
        const artistId = video.snippet?.channelId;
        const artistName = video.snippet?.channelTitle;
        
        if (!artistId || artistId === channelId) continue; // Excluir artista actual
        
        if (!artistCount[artistId]) {
          artistCount[artistId] = {
            channelId: artistId,
            channelTitle: artistName,
            count: 0,
            sampleVideo: video
          };
        }
        artistCount[artistId].count++;
      }

      // Ordenar por frecuencia y tomar top
      const sortedArtists = Object.values(artistCount)
        .sort((a, b) => b.count - a.count)
        .slice(0, parseInt(maxResults));

      // Obtener detalles de los canales
      const channelIds = sortedArtists.map(a => a.channelId).join(',');
      
      if (!channelIds) {
        return { artists: [] };
      }

      const channelsResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/channels`, {
        part: 'snippet,statistics',
        id: channelIds
      });

      // Combinar datos
      const detailedArtists = sortedArtists.map(artist => {
        const channelDetails = channelsResponse.data.items.find(c => c.id === artist.channelId);
        return {
          channelId: artist.channelId,
          channelTitle: artist.channelTitle,
          thumbnail: channelDetails?.snippet?.thumbnails?.default?.url || 
                     artist.sampleVideo?.snippet?.thumbnails?.default?.url,
          subscriberCount: channelDetails?.statistics?.subscriberCount,
          videoCount: channelDetails?.statistics?.videoCount,
          relevanceScore: artist.count
        };
      });

      return { artists: detailedArtists };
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
 * Obtener canciones de artistas similares (para la cola)
 * GET /api/recommendations/discover/:videoId
 */
export const getDiscoverSongs = async (req, res) => {
  try {
    const { videoId } = req.params;
    const { maxResults = 10, excludeChannelId } = req.query;

    if (!videoId) {
      return res.status(400).json({ error: 'videoId is required' });
    }

    const cacheKey = `discover:${videoId}:${maxResults}`;
    
    const result = await getCachedOrFetch(cacheKey, async () => {
      // Obtener videos relacionados
      const relatedResponse = await makeApiRequest(`${YOUTUBE_API_BASE}/search`, {
        part: 'snippet',
        relatedToVideoId: videoId,
        type: 'video',
        maxResults: 30
      });

      const relatedVideos = relatedResponse.data.items || [];
      
      // Filtrar videos de artistas diferentes al actual
      const fromOtherArtists = excludeChannelId 
        ? relatedVideos.filter(v => v.snippet?.channelId !== excludeChannelId)
        : relatedVideos;

      const videoIds = fromOtherArtists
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
      const detailedItems = fromOtherArtists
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
        .filter(Boolean)
        .slice(0, parseInt(maxResults));

      return { items: detailedItems };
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
