import { type NextRequest, NextResponse } from 'next/server';
import { getAppMode, getPublicAppMode } from '@radsysx/clinical-web/env';

export function proxy(request: NextRequest) {
  // Older research builds may have left private files under public/uploads.
  if (!request.nextUrl.pathname.startsWith('/api/biomedparse/') ||
      getAppMode() !== 'research' || getPublicAppMode() !== 'research') {
    return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  return NextResponse.next();
}

export const config = { matcher: ['/uploads/:path*', '/api/biomedparse/:path*'] };
