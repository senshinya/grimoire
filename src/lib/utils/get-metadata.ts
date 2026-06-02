import { convert } from 'html-to-text';
import { performance } from 'perf_hooks';
import sanitize from 'sanitize-html';
import urlMetadata from 'url-metadata';

import { extract, extractFromHtml } from '@extractus/article-extractor';

import { createPerformanceLogs } from './logs-formatting';

import type { Metadata } from '$lib/types/Metadata.type';

const getIconUrl = async (pageUrl: string, iconPath: string): Promise<string> => {
	if (!iconPath) return '';

	const baseUrl = new URL(pageUrl).origin.replace(/\/$/, '');
	iconPath = iconPath.split('?')[0].replace(/^\//, '');

	let fullIconUrl = iconPath.startsWith('http') ? iconPath : `${baseUrl}/${iconPath}`;

	try {
		const response = await fetch(fullIconUrl, { method: 'HEAD' });
		if (response.ok) {
			const contentType = response.headers.get('content-type');
			if (contentType && contentType.startsWith('image/')) {
				return fullIconUrl;
			}
		}
	} catch (error) {
		console.error('Error checking icon URL:', error);
	}

	return '';
};

// A browser-like User-Agent and a hard timeout. Many sites reject the default
// runtime UA (yielding 403/empty bodies), and without a timeout a slow/unreachable
// host hangs the request. Failures must NOT throw — see fetchHtml below (issue #171).
const FETCH_TIMEOUT_MS = 15000;
const BROWSER_USER_AGENT =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function fetchHtml(url: string): Promise<string> {
	try {
		const response = await fetch(url, {
			headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'text/html,*/*' },
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
		});
		if (!response.ok) {
			console.error(`fetchHtml: ${url} returned HTTP ${response.status}`);
			return '';
		}
		return await response.text();
	} catch (error) {
		// DNS failure, connection refused, TLS error, timeout, offline, etc.
		// Return empty HTML so the caller can still produce a minimal bookmark
		// from the URL itself instead of failing the whole request (issue #171).
		console.error(`fetchHtml: failed to fetch ${url}:`, error);
		return '';
	}
}

const removeExtraEmptyLines = (html: string) => html.replace(/\n\s*\n/g, '\n');
const htmlToText = (html: string) => removeExtraEmptyLines(convert(html, { wordwrap: false }));
const sanitizeHtml = (html: string) => sanitize(html);

const articleExtractorScraper = async (html: string, url: string): Promise<Partial<Metadata>> => {
	let articleExtractorMetadata;

	if (html !== '') {
		articleExtractorMetadata = await extractFromHtml(html, url).catch((error) => {
			console.error('articleExtractorScraper.extractFromHtml', error);
			return null;
		});
	} else {
		articleExtractorMetadata = await extract(url).catch((error) => {
			console.error('articleExtractorScraper.extract', error);
			return null;
		});
	}

	return {
		url: articleExtractorMetadata?.url,
		title: articleExtractorMetadata?.title,
		description: articleExtractorMetadata?.description,
		author: articleExtractorMetadata?.author,
		mainImageUrl: articleExtractorMetadata?.image,
		contentHtml: articleExtractorMetadata?.content
			? sanitizeHtml(articleExtractorMetadata?.content)
			: '',
		contentPublishedDate: articleExtractorMetadata?.published
	};
};

async function urlMetadataScraper(html: string, url: string): Promise<Partial<Metadata>> {
	try {
		const urlMetadataMetadata =
			html !== ''
				? await urlMetadata(null, {
						parseResponseObject: new Response(html, { headers: { 'content-type': 'text/html' } })
					})
				: await urlMetadata(url);

		const iconUrls = urlMetadataMetadata?.favicons
			?.map((favicon: { href: string; sizes?: string }) => {
				const isPng = favicon.href.endsWith('.png');
				const faviconSize = +(favicon.sizes?.split('x')?.[0] ?? '0');
				const isBestSize = faviconSize && (faviconSize <= 120 || faviconSize >= 64);
				return isPng && isBestSize ? favicon.href : null;
			})
			.filter(Boolean);

		const iconUrl = await getIconUrl(
			url,
			iconUrls?.[0] || urlMetadataMetadata?.favicons?.[0]?.href || ''
		);
		// Guard against undefined: when neither `image` nor `og:image` is present,
		// calling `.includes()` on `undefined` throws and discards all metadata.
		const mainImageUrl: string = urlMetadataMetadata?.image || urlMetadataMetadata?.['og:image'] || '';

		return {
			url: urlMetadataMetadata?.url || urlMetadataMetadata?.['og:url'],
			title: urlMetadataMetadata?.title || urlMetadataMetadata?.['og:title'],
			description: urlMetadataMetadata?.description || urlMetadataMetadata?.['og:description'],
			author: urlMetadataMetadata?.author || urlMetadataMetadata?.['twitter:creator'],
			mainImageUrl: mainImageUrl.includes(',http') ? mainImageUrl.split(',http')[0] : mainImageUrl,
			iconUrl
		};
	} catch (error) {
		console.error('Error in urlMetadataScraper:', error);
		return { url };
	}
}

export async function getMetadata(url: string, providedHtml?: string): Promise<Metadata> {
	const startTime = performance.now();
	const html: string = providedHtml || (await fetchHtml(url));
	const fetchHtmlTime = providedHtml ? 0 : performance.now() - startTime;

	const urlMetadataStart = performance.now();
	const urlMetadataMetadata = await urlMetadataScraper(html, url);
	const urlMetadataTime = performance.now() - urlMetadataStart;

	const articleExtractorStart = performance.now();
	const articleExtractorMetadata = await articleExtractorScraper(html, url);
	const articleExtractorTime = performance.now() - articleExtractorStart;

	const firstParagraph = html?.match(/<p[^>]*>(.*?)<\/p>/)?.[1];
	const domain = new URL(url).hostname.replace('www.', '');

	const contentHtmlStart = performance.now();
	const contentText = articleExtractorMetadata?.contentHtml
		? htmlToText(articleExtractorMetadata.contentHtml) || htmlToText(html)
		: '';
	const contentTextTime = performance.now() - contentHtmlStart;
	const totalTime = performance.now() - startTime;

	const logs = createPerformanceLogs([
		['⏱️ Fetch HTML time:', fetchHtmlTime, 'ms'],
		['⏱️ URL Metadata Scraper time:', urlMetadataTime, 'ms'],
		['⏱️ Article Extractor Scraper time:', articleExtractorTime, 'ms'],
		['⏱️ Content Text time:', contentTextTime, 'ms'],
		['⏱️ Total execution time:', totalTime, 'ms']
	]);
	console.debug(logs);

	return {
		// Always keep the URL the user actually asked to bookmark. Scrapers can
		// report a different URL (e.g. a schema.org ImageObject's itemprop url),
		// which previously hijacked the bookmark so it opened the header image
		// instead of the page (issue #152).
		url,
		domain,
		title: urlMetadataMetadata?.title || articleExtractorMetadata?.title || '',
		description:
			urlMetadataMetadata?.description ||
			articleExtractorMetadata?.description ||
			firstParagraph ||
			null,
		author: urlMetadataMetadata?.author || articleExtractorMetadata?.author || null,
		contentText,
		contentHtml: articleExtractorMetadata?.contentHtml || sanitizeHtml(html) || null,
		contentType: null,
		contentPublishedDate: articleExtractorMetadata?.contentPublishedDate || null,
		mainImageUrl:
			urlMetadataMetadata?.mainImageUrl || articleExtractorMetadata?.mainImageUrl || null,
		iconUrl: urlMetadataMetadata?.iconUrl || null
	};
}
