/** Sanitized Volcengine Ark Seedream HTTP recordings for deterministic offline replay tests. */

export const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

export interface RecordedHttpResponse {
  readonly status: number
  readonly headers?: Readonly<Record<string, string>>
  readonly body: string
}

export const seedreamRecordings = {
  baseUrl: 'https://ark.example.test/api/v3',
  path: '/api/v3/images/generations',
  requests: {
    proTextToImage: {
      model: 'doubao-seedream-5-0-pro-260628',
      prompt: '画一只猫，站在雨后的青石板巷口',
      size: '2K',
      response_format: 'url',
      optimize_prompt_options: { mode: 'standard' },
      watermark: false,
    },
    proSingleImageToImage: {
      model: 'doubao-seedream-5-0-pro-260628',
      prompt: '把这只猫改成水彩风格',
      image: 'https://media.example.test/inputs/cat-01.png',
      size: '2048x2048',
      response_format: 'url',
      optimize_prompt_options: { mode: 'fast' },
      output_format: 'png',
      watermark: false,
    },
    proMultiImageToImage: {
      model: 'doubao-seedream-5-0-pro-260628',
      prompt: '融合两张参考图的构图与材质',
      image: [
        'https://media.example.test/inputs/cat-01.png',
        `data:image/png;base64,${TINY_PNG_BASE64}`,
      ],
      size: '1.5K',
      response_format: 'url',
      optimize_prompt_options: { mode: 'standard' },
      watermark: true,
    },
    proTransparentEdit: {
      model: 'doubao-seedream-5-0-pro-260628',
      prompt: '去掉背景只保留主体',
      image: 'https://media.example.test/inputs/cat-alpha.png',
      size: '2K',
      response_format: 'url',
      optimize_prompt_options: { mode: 'standard' },
      background: 'transparent',
      output_format: 'png',
      watermark: false,
    },
    proLayerDecomposition: {
      model: 'doubao-seedream-5-0-pro-260628',
      image: 'https://media.example.test/inputs/poster.png',
      size: 'auto',
      response_format: 'url',
      optimize_prompt_options: { mode: 'standard' },
      layer_decomposition: true,
      watermark: false,
    },
    seedream55TextToImage: {
      model: 'doubao-seedream-5-5-261028',
      prompt: '画一只猫在霓虹雨夜屋顶',
      size: '2K',
      output_format: 'png',
      response_format: 'url',
      watermark: false,
      background: 'auto',
      optimize_prompt_options: { mode: 'standard' },
    },
    seedream55ImageToImage: {
      model: 'doubao-seedream-5-5-261028',
      prompt: '保留角色外观，改为暖阳胶片质感',
      image: 'https://media.example.test/inputs/hero-01.png',
      size: '2048x1152',
      output_format: 'jpeg',
      response_format: 'url',
      watermark: false,
      background: 'opaque',
      optimize_prompt_options: { mode: 'standard' },
    },
    seedream55LayerDecomposition: {
      model: 'doubao-seedream-5-5-261028',
      image: 'https://media.example.test/inputs/poster-55.png',
      size: 'auto',
      output_format: 'jpeg',
      response_format: 'url',
      watermark: false,
      layer_decomposition: true,
      layer_decomposition_options: {
        max_images: 12,
        text_recognition: true,
      },
    },
  },
  responses: {
    proTextToImageSuccess: {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'x-tt-logid': '20261216190000arkpro01',
      },
      body: JSON.stringify({
        model: 'doubao-seedream-5-0-pro-260628',
        created: 1797446400,
        data: [
          {
            url: 'https://cdn.example.test/outputs/pro-t2i.jpeg?X-Signature=fixture-redacted',
            size: '2048x2048',
          },
        ],
        usage: {
          generated_images: 1,
          output_tokens: 16384,
          total_tokens: 16384,
        },
      }),
    },
    proImageToImageUrlSuccess: {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'req-ark-i2i-01',
      },
      body: JSON.stringify({
        model: 'doubao-seedream-5-0-pro-260628',
        created: 1797446405,
        data: [
          {
            url: 'https://cdn.example.test/outputs/pro-i2i.png?X-Signature=fixture-redacted',
            output_format: 'png',
            size: '2048x2048',
          },
        ],
        usage: {
          generated_images: 1,
          prompt_tokens: 120,
          output_tokens: 16384,
          total_tokens: 16504,
        },
      }),
    },
    proImageToImageBase64Success: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'doubao-seedream-5-0-pro-260628',
        created: 1797446410,
        data: [
          {
            b64_json: TINY_PNG_BASE64,
            output_format: 'png',
            size: '1536x1536',
          },
        ],
        usage: {
          generated_images: 1,
          total_tokens: 10240,
        },
      }),
    },
    proLayerDecompositionSuccess: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'doubao-seedream-5-0-pro-260628',
        created: 1797446420,
        data: [
          {
            url: 'https://cdn.example.test/outputs/layer-2.png',
            z_index: 2,
            bounding_box: { absolute: [100, 120, 400, 500], normalized: [0.1, 0.12, 0.4, 0.5] },
            name: 'foreground',
          },
          {
            url: 'https://cdn.example.test/outputs/layer-0.jpeg',
            output_format: 'jpeg',
            z_index: 0,
            name: 'background',
          },
          {
            url: 'https://cdn.example.test/outputs/layer-1.png',
            z_index: 1,
            bounding_box: { absolute: [50, 60, 800, 900], normalized: [0.05, 0.06, 0.8, 0.9] },
            name: 'subject',
          },
        ],
        usage: {
          generated_images: 3,
          total_tokens: 49152,
        },
      }),
    },
    seedream55TextToImageSuccess: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'doubao-seedream-5-5-261028',
        created: 1797446430,
        data: [
          {
            url: 'https://cdn.example.test/outputs/s55-t2i.png',
            output_format: 'png',
            size: '2048x2048',
          },
        ],
        usage: {
          generated_images: 1,
          output_tokens: 16384,
          total_tokens: 16384,
        },
      }),
    },
    seedream55ImageToImageSuccess: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'doubao-seedream-5-5-261028',
        created: 1797446435,
        data: [
          {
            url: 'https://cdn.example.test/outputs/s55-i2i.jpeg',
            size: '2048x1152',
          },
        ],
        usage: {
          generated_images: 1,
          total_tokens: 16384,
        },
      }),
    },
    seedream55LayerDecompositionSuccess: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'doubao-seedream-5-5-261028',
        created: 1797446440,
        data: [
          {
            url: 'https://cdn.example.test/outputs/s55-layer-1',
            z_index: 1,
            bounding_box: { absolute: [20, 30, 500, 200], normalized: [0.02, 0.03, 0.5, 0.2] },
            text_recognition: { text: 'HUA', lines: [] },
          },
          {
            url: 'https://cdn.example.test/outputs/s55-layer-0',
            z_index: 0,
          },
        ],
        usage: {
          generated_images: 2,
          total_tokens: 32768,
        },
      }),
    },
    invalidParameter400: {
      status: 400,
      headers: {
        'content-type': 'application/json',
        'x-tt-logid': '20261216190000err400',
      },
      body: JSON.stringify({
        error: {
          code: 'InvalidParameter',
          message: 'Rejected prompt: 画一只猫 for api key fixture-only',
          type: 'BadRequest',
        },
      }),
    },
    unauthorized401: {
      status: 401,
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'req-ark-401',
      },
      body: JSON.stringify({
        code: 'AuthenticationError',
        message: 'Invalid credentials: Bearer fixture-only',
      }),
    },
    plainTextAuth401: {
      status: 401,
      headers: { 'content-type': 'text/plain' },
      body: 'Request denied by Key Auth check for fixture-only.',
    },
    forbidden403: {
      status: 403,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        error: {
          code: 'AccessDenied',
          message: 'Model is not enabled for key fixture-only',
        },
      }),
    },
    unprocessable422: {
      status: 422,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        error: {
          code: 'InvalidImage',
          message: 'Input image failed verification for 画一只猫',
        },
      }),
    },
    timeout408: {
      status: 408,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        error: {
          code: 'RequestTimeout',
          message: 'Upstream timed out while processing 画一只猫',
        },
      }),
    },
    rateLimited429: {
      status: 429,
      headers: {
        'content-type': 'application/json',
        'retry-after': '5',
        'x-tt-logid': '20261216190000err429',
      },
      body: JSON.stringify({
        error: {
          code: 'RateLimitExceeded',
          message: 'Account rate limit reached for fixture-only',
          type: 'TooManyRequests',
        },
      }),
    },
    serverError500: {
      status: 500,
      headers: {
        'content-type': 'application/json',
        'x-tt-logid': '20261216190000err500',
      },
      body: JSON.stringify({
        error: {
          code: 'InternalServiceError',
          message: 'Internal error while generating 画一只猫',
        },
      }),
    },
    badGateway502Html: {
      status: 502,
      headers: { 'content-type': 'text/html' },
      body: '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>fixture-only</body></html>',
    },
    serviceUnavailable503: {
      status: 503,
      headers: {
        'content-type': 'application/json',
        'retry-after': '12',
      },
      body: JSON.stringify({
        error: {
          code: 'ServiceUnavailable',
          message: 'Server overloaded, retry later',
        },
      }),
    },
    okNestedPermanentError: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        error: {
          code: 50411,
          message: 'Input image is not allowed for prompt 画一只猫',
        },
      }),
    },
    okNestedTransientError: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        error: {
          code: 'ServiceBusy',
          message: 'Too many requests, please try again later',
        },
      }),
    },
    perImageRefusal: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'doubao-seedream-5-0-pro-260628',
        data: [
          {
            error: {
              code: 'OutputImageSensitiveContentDetected',
              message: 'Generated image blocked for 画一只猫',
            },
          },
        ],
      }),
    },
    emptyData: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ data: [] }),
    },
    malformedJson: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"data": [',
    },
    unsafeHttpOutputUrl: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        data: [{ url: 'http://insecure.example.test/out.png' }],
      }),
    },
    malformedBase64Output: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        data: [{ b64_json: 'A' }],
      }),
    },
    brokenLayerMissingBoundingBox: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        data: [
          { url: 'https://cdn.example.test/outputs/layer-0.png', z_index: 0 },
          { url: 'https://cdn.example.test/outputs/layer-1.png', z_index: 1 },
        ],
      }),
    },
  } satisfies Record<string, RecordedHttpResponse>,
} as const

export type SeedreamFixtureResponseName = keyof typeof seedreamRecordings.responses

export function replaySeedreamResponse(name: SeedreamFixtureResponseName): Response {
  const fixture = seedreamRecordings.responses[name]
  return new Response(fixture.body, {
    status: fixture.status,
    headers: fixture.headers,
  })
}
