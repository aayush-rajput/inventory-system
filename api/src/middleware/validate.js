/**
 * validate({ params, query, body }) - each value is a Zod schema.
 * Parsed (and type-converted) values land in req.valid.params / .query / .body.
 * A failure throws a ZodError which the error handler turns into a 400 response.
 */
const validate = (schemas) => (req, _res, next) => {
  req.valid = {};
  for (const part of ['params', 'query', 'body']) {
    if (schemas[part]) req.valid[part] = schemas[part].parse(req[part] ?? {});
  }
  next();
};

module.exports = validate;
