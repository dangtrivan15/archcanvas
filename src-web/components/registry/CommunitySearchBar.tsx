import { useCommunityBrowserStore } from '@/store/communityBrowserStore';

export function CommunitySearchBar() {
  const query = useCommunityBrowserStore((s) => s.query);
  const setQuery = useCommunityBrowserStore((s) => s.setQuery);

  return (
    <div className="p-2">
      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search community registry…"
        className="w-full rounded border border-input bg-background px-3 py-1.5 text-sm text-foreground"
        data-testid="community-search-input"
      />
    </div>
  );
}
