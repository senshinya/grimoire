import { getMetadata } from '$lib/utils/get-metadata';
import chalk from 'chalk';

import { json } from '@sveltejs/kit';

import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	const { url } = await request.json();

	if (!url || typeof url !== 'string') {
		return json({ error: 'A "url" string is required' }, { status: 400 });
	}

	console.debug('Fetching metadata for URL: ', chalk.blue.underline(url) + '\n');

	try {
		const metadata = await getMetadata(url);
		console.debug('Fetched metadata', {
			...metadata,
			// contentHtml/contentText can be null when the page couldn't be fetched.
			contentHtml: `${(metadata.contentHtml ?? '').slice(0, 100)}...`,
			contentText: `${(metadata.contentText ?? '').slice(0, 100)}...`
		});

		return json({ metadata }, { status: 200 });
	} catch (error) {
		// getMetadata is designed not to throw on fetch failures, but malformed
		// input (e.g. an unparseable URL) can still throw. Degrade gracefully to
		// minimal metadata so the user can still save the bookmark (issue #171).
		console.error('fetch-metadata: falling back to minimal metadata for', url, error);
		let domain = '';
		try {
			domain = new URL(url).hostname.replace('www.', '');
		} catch {
			/* keep domain empty for non-URL input */
		}
		return json(
			{
				metadata: {
					url,
					domain,
					title: '',
					description: null,
					author: null,
					contentText: '',
					contentHtml: null,
					contentType: null,
					contentPublishedDate: null,
					mainImageUrl: null,
					iconUrl: null
				}
			},
			{ status: 200 }
		);
	}
};
