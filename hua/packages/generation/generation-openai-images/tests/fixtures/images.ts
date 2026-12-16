/** Local HTTP recording with a dummy key. Identical request fields are stored once. */

export const recording = {
  "request": {
    "method": "POST",
    "path": "/v1/images/generations",
    "headers": {
      "authorization": "Bearer fixture-only",
      "content-type": "application/json"
    },
    "body": {
      "model": "gpt-image-1",
      "prompt": "画一只猫",
      "size": "1024x1024",
      "quality": "medium",
      "n": 1,
      "output_format": "png"
    }
  },
  "responses": {
    "success": {
      "status": 200,
      "body": "{\"created\":1797422400,\"output_format\":\"png\",\"data\":[{\"b64_json\":\"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=\"}],\"usage\":{\"input_tokens\":8,\"input_tokens_details\":{\"text_tokens\":8,\"image_tokens\":0},\"output_tokens\":1056,\"total_tokens\":1064}}"
    },
    "invalid": {
      "status": 400,
      "body": "{\"error\":{\"type\":\"invalid_request_error\",\"message\":\"Rejected prompt: 画一只猫\"}}"
    },
    "unauthorized": {
      "status": 401,
      "body": "{\"error\":{\"type\":\"invalid_request_error\",\"message\":\"Rejected key: fixture-only\"}}"
    },
    "timeout": {
      "status": 408,
      "body": "{\"error\":{\"type\":\"request_timeout\"}}"
    },
    "limited": {
      "status": 429,
      "body": "{\"error\":{\"type\":\"rate_limit_error\"}}"
    },
    "unavailable": {
      "status": 503,
      "body": "{\"error\":{\"type\":\"server_error\"}}"
    },
    "unknown": {
      "status": 200,
      "body": "{\"data\":[]}"
    },
    "malformed": {
      "status": 200,
      "body": "{"
    }
  }
} as const
