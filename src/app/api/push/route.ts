import { pushEndpoint } from '@/server/web-push';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = pushEndpoint;
export const POST = pushEndpoint;
export const DELETE = pushEndpoint;
