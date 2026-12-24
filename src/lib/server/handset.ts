/**
 * Who a paired phone may be.
 *
 * The phone's token belongs to a ServiceAccount that can do one thing:
 * impersonate. RBAC names, one by one, the users and groups it may borrow. And
 * the apiserver treats a request's `Impersonate-*` headers as a whole: one group
 * it may not borrow and the entire request is refused, whatever the other groups
 * allow. So a phone carrying every group of its owner stopped working the day
 * the identity provider added one the ClusterRole did not list, with a 403 that
 * named neither.
 *
 * The apiserver is therefore asked, with the very token the phone will hold,
 * which names that token may borrow. Only those are written into the kubeconfig.
 * Leaving a group out is always safe: RBAC only ever adds rights, so an identity
 * with fewer groups can do less, never more.
 *
 * No SvelteKit import and an injected `call`: tested by `node --test`.
 */

export type ApiReply = { status: number; body: unknown };

/** Calls the apiserver as the phone would: with its token, and `as` when given. */
export type CallAsHandset = (
	path: string,
	body: unknown,
	as?: { user: string; groups: string[] }
) => Promise<ApiReply>;

export type HandsetIdentity = {
	/** The user the phone acts as. Absent when it uses the token's own rights. */
	user?: string;
	/** Groups written into the kubeconfig. */
	groups: string[];
	/** Groups of the signed-in user the phone's account may not borrow. */
	leftOut: string[];
	/** Can this identity list pods? False means the app will open on a refusal. */
	readsPods: boolean;
};

/** The cluster is not set up for this phone. The message says what to change. */
export class PairingRefused extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'PairingRefused';
	}
}

const REVIEW = 'apis/authorization.k8s.io/v1/selfsubjectaccessreviews';

const review = (resourceAttributes: Record<string, string>) => ({
	apiVersion: 'authorization.k8s.io/v1',
	kind: 'SelfSubjectAccessReview',
	spec: { resourceAttributes }
});

const messageOf = (reply: ApiReply): string =>
	(reply.body as { message?: string } | null)?.message ?? `HTTP ${reply.status}`;

const allowed = (reply: ApiReply): boolean =>
	(reply.body as { status?: { allowed?: boolean } } | null)?.status?.allowed === true;

export async function handsetIdentity(
	wanted: { user: string; groups: string[] } | undefined,
	account: string,
	call: CallAsHandset
): Promise<HandsetIdentity> {
	/** Throws on anything but an answer: "could not ask" is not "refused". */
	const mayBorrow = async (resource: 'users' | 'groups', name: string): Promise<boolean> => {
		const reply = await call(REVIEW, review({ verb: 'impersonate', group: '', resource, name }));
		if (reply.status >= 400) {
			throw new Error(`The apiserver did not say what ${account} may do: ${messageOf(reply)}`);
		}
		return allowed(reply);
	};

	const groups: string[] = [];
	const leftOut: string[] = [];

	if (wanted) {
		if (!(await mayBorrow('users', wanted.user))) {
			throw new PairingRefused(
				`${account} may not impersonate the user ${wanted.user}. ` +
					`Add ${wanted.user} to the resourceNames of its impersonation ClusterRole.`
			);
		}
		const answers = await Promise.all(wanted.groups.map((name) => mayBorrow('groups', name)));
		wanted.groups.forEach((name, i) => (answers[i] ? groups : leftOut).push(name));
	}

	// The proof, and not a formality: a request exactly like the ones the phone
	// will send. If impersonation were still refused, this is where it shows,
	// before a credential that opens nothing is handed over.
	const as = wanted && { user: wanted.user, groups };
	const proof = await call(REVIEW, review({ verb: 'list', group: '', resource: 'pods' }), as);
	if (proof.status >= 400) {
		throw new PairingRefused(
			`The apiserver refused the identity this phone would use` +
				`${as ? ` (${[as.user, ...as.groups].join(', ')})` : ''}: ${messageOf(proof)}`
		);
	}

	return { user: wanted?.user, groups, leftOut, readsPods: allowed(proof) };
}
