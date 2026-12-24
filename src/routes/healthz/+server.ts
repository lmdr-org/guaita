import { text } from '@sveltejs/kit';

/** Liveness: the process answers. Nothing else — an unreachable apiserver must
 *  not send the app into a restart loop. */
export const GET = () => text('ok');
