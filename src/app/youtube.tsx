import { Redirect, useLocalSearchParams } from 'expo-router';
import { YouTubeHome, type SearchFilter } from '@/youtube/YouTubeHome';

/** YouTube Music as its own screen; search queries route straight into the unified search screen. */
export default function YouTube() {
  const { q, filter } = useLocalSearchParams<{ q?: string; filter?: SearchFilter }>();
  if (q) {
    return <Redirect href={{ pathname: '/search', params: { q, filter } }} />;
  }
  return <YouTubeHome initialFilter={filter} />;
}
