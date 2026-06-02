import { executeImport } from '$lib/utils/bookmark-import/execute-import';
import joi from 'joi';

import type { Actions } from './$types';
import type { BookmarkEdit } from '$lib/types/Bookmark.type';

export const actions: Actions = {
	default: async ({ locals, request }) => {
		const ownerId = locals.user?.id;

		if (!ownerId) {
			return {
				success: false,
				error: 'Unauthorized'
			};
		}

		const requestBody = await request.formData();

		let bookmarks: BookmarkEdit[];
		try {
			bookmarks = JSON.parse(requestBody.get('bookmarks') as string);
		} catch {
			return { success: false, error: 'Malformed import payload', status: 400 };
		}

		if (!Array.isArray(bookmarks) || bookmarks.length === 0) {
			return { success: false, error: 'No bookmarks to import', status: 400 };
		}

		// Allow ANY scheme (browser exports contain javascript:, place:, data:, etc.)
		// rather than joi's default http/https-only uri() — those entries should be
		// reported as skipped, not abort the whole import.
		const bookmarkSchema = joi.object({
			url: joi.string().uri({ scheme: [/.+/] }).required(),
			domain: joi.string().allow('').optional(),
			title: joi.string().required(),
			description: joi.string().allow(null, '').optional(),
			category: joi
				.object({
					id: joi.number(),
					name: joi.string().required()
				})
				.required(),
			mainImageUrl: joi.string().allow(null, '').optional(),
			iconUrl: joi.string().allow(null, '').optional(),
			author: joi.string().allow(null, '').optional(),
			contentText: joi.string().allow(null, '').optional(),
			contentHtml: joi.string().allow(null, '').optional(),
			contentType: joi.string().allow(null, '').optional(),
			contentPublishedDate: joi.date().allow(null).optional(),
			importance: joi.number().allow(null).required(),
			flagged: joi.boolean().allow(null).required(),
			note: joi.string().allow(null, '').optional(),
			bookmarkTags: joi
				.array()
				.items(
					joi.object({
						label: joi.string().required(),
						value: joi.string().required()
					})
				)
				.optional()
		});

		// Validate each bookmark independently. A single invalid entry (a separator,
		// a bookmarklet, a malformed URL — all common in real browser exports) used
		// to fail the entire array, so the whole import "silently" failed with a
		// generic error (issue #191). Now bad entries are reported as failures while
		// the rest still import.
		const valid: BookmarkEdit[] = [];
		const invalid: Array<{
			success: false;
			error: string;
			bookmark: { id: number; url: string; title: string; category: string; success: false };
		}> = [];

		bookmarks.forEach((bookmark, index) => {
			const { error } = bookmarkSchema.validate(bookmark);
			if (error) {
				invalid.push({
					success: false,
					error: error.message,
					bookmark: {
						id: (bookmark as any)?.id ?? index + 1,
						url: (bookmark as any)?.url ?? '',
						title: (bookmark as any)?.title ?? '(invalid entry)',
						category: (bookmark as any)?.category?.name ?? '',
						success: false
					}
				});
			} else {
				valid.push(bookmark);
			}
		});

		if (valid.length === 0) {
			return {
				success: false,
				error: `All ${bookmarks.length} bookmarks failed validation. First error: ${invalid[0]?.error}`,
				status: 400
			};
		}

		try {
			const result = await executeImport(valid, ownerId);

			// Fold the validation failures into the result so the UI's "failed items"
			// table shows exactly which entries were skipped and why.
			const merged = {
				total: bookmarks.length,
				successful: result.successful,
				failed: result.failed + invalid.length,
				results: [...result.results, ...invalid]
			};

			return { success: true, data: merged, status: 201 };
		} catch (error: any) {
			console.error('Error importing bookmarks:', error?.message);

			return { success: false, error: error?.message ?? 'Unknown error', status: 500 };
		}
	}
};
