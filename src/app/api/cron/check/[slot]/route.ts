import { scheduledCheck } from '@/server/scheduled-check';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(request: Request, context: { params: Promise<{ slot: string }> }) {
  return scheduledCheck(request, (await context.params).slot);
}
