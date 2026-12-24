import { AppUpdatedBanner } from '@/components/layout/AppUpdatedBanner';
import { FileErrorBanner } from '@/components/layout/FileErrorBanner';

/** The banners under the menubar that only the website has: a new build is ready, and a failed Open or save. */
export function WebsiteBanners() {
  return (
    <>
      <AppUpdatedBanner />
      <FileErrorBanner />
    </>
  );
}
