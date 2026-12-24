<script lang="ts">
	import { resolve } from '$app/paths';
	import { enterDemo } from '$lib/demo/mode';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
</script>

<Card.Root>
	<Card.Header>
		<Card.Title class="text-sm">Demo</Card.Title>
		<Card.Description>
			An invented cluster with nine things to find and repair. It lives in this tab: nothing is sent
			anywhere, and your own clusters and preferences are left as they are.
		</Card.Description>
	</Card.Header>
	<Card.Footer>
		<Button variant="outline" size="sm" onclick={() => enterDemo(resolve('/'))}>
			Open the demo
		</Button>
	</Card.Footer>
</Card.Root>
