/**
 * Reusable tenant-scoping mechanism.
 *
 * PROBLEM this solves: it is easy to "add a collegeId field" to a schema and
 * still leak data across tenants, because nothing stops a developer from
 * writing `Model.findById(req.params.id)` and forgetting the college filter.
 * Every future module inherits that risk if isolation is left to be
 * "remembered" per-controller.
 *
 * FIX: any Mongoose schema that stores tenant-owned data calls
 * `withTenantScope(schema)`. That attaches a small set of statics
 * (scopedFind, scopedFindById, scopedCreate, scopedUpdateById,
 * scopedDeleteById, scopedCount) that ALL require an explicit `collegeId`
 * argument and merge it into the query filter (or the document being
 * created) themselves. Controllers are written to call ONLY these statics
 * for tenant-owned models - never the raw Mongoose methods - so the tenant
 * boundary is enforced at the data-access layer, not re-implemented (and
 * potentially forgotten) in every controller.
 *
 * The `collegeId` passed to every scoped call must come from
 * `req.tenant.collegeId`, which `middleware/authenticate.js` resolves from
 * the authenticated user's record IN THE DATABASE - never from
 * req.body/req.query/req.params. That is what makes collegeId spoofing
 * impossible: even if a client sends a different collegeId in the request,
 * the scoping layer never looks at it.
 */

const mongoose = require('mongoose');

// Removes any attempt to write the `college` field from an update document,
// whether it is a plain {field: value} update or uses operators ($set, ...).
function stripCollege(update = {}) {
  const clean = {};
  for (const [key, value] of Object.entries(update)) {
    if (key === 'college') continue;
    if (key.startsWith('$') && value && typeof value === 'object' && !Array.isArray(value)) {
      const { college, ...rest } = value; // eslint-disable-line no-unused-vars
      clean[key] = rest;
    } else {
      clean[key] = value;
    }
  }
  return clean;
}

function withTenantScope(schema) {
  schema.statics.scopedFind = function scopedFind(collegeId, filter = {}, projection, options) {
    assertCollegeId(collegeId);
    return this.find({ ...filter, college: collegeId }, projection, options);
  };

  schema.statics.scopedFindOne = function scopedFindOne(collegeId, filter = {}, projection, options) {
    assertCollegeId(collegeId);
    return this.findOne({ ...filter, college: collegeId }, projection, options);
  };

  // Looking a document up by _id AND college in the SAME query is the crux
  // of the isolation guarantee: if the id belongs to a different college,
  // the document simply does not match the filter and this resolves to
  // `null` - the caller gets an indistinguishable-from-not-found response,
  // never a peek at another tenant's data.
  schema.statics.scopedFindById = function scopedFindById(collegeId, id, projection, options) {
    assertCollegeId(collegeId);
    if (!id) return null;
    return this.findOne({ _id: id, college: collegeId }, projection, options);
  };

  schema.statics.scopedCreate = function scopedCreate(collegeId, data = {}, options = {}) {
    assertCollegeId(collegeId);
    // Any `college` field the caller tried to sneak into `data` is
    // overwritten last, so it can never win against the authenticated
    // tenant context.
    return this.create([{ ...data, college: collegeId }], options).then((documents) => documents[0]);
  };

  schema.statics.scopedUpdateById = function scopedUpdateById(collegeId, id, update = {}, options = {}) {
    assertCollegeId(collegeId);
    if (!id) return null;
    // Strip any attempt to move a document to a different tenant.
    // eslint-disable-next-line no-unused-vars
    const { college, ...safeUpdate } = update;
    return this.findOneAndUpdate(
      { _id: id, college: collegeId },
      { $set: safeUpdate },
      { new: true, runValidators: true, ...options }
    );
  };

  schema.statics.scopedDeleteById = function scopedDeleteById(collegeId, id) {
    assertCollegeId(collegeId);
    if (!id) return null;
    return this.findOneAndDelete({ _id: id, college: collegeId });
  };

  // Atomic, tenant-scoped compare-and-set. `filter` may carry extra
  // conditions (e.g. { status: 'PLACED' }) so the write only happens if the
  // document is STILL in the state the caller validated - this is how the
  // order workflow stays safe under concurrent requests without needing
  // multi-document transactions. Resolves to null when nothing matched.
  // `update` may use operators ($set/$push/$inc ...); any `college` key in it
  // is stripped.
  schema.statics.scopedFindOneAndUpdate = function scopedFindOneAndUpdate(
    collegeId,
    filter = {},
    update = {},
    options = {}
  ) {
    assertCollegeId(collegeId);
    return this.findOneAndUpdate({ ...filter, college: collegeId }, stripCollege(update), {
      new: true,
      runValidators: true,
      ...options,
    });
  };

  schema.statics.scopedUpdateMany = function scopedUpdateMany(collegeId, filter = {}, update = {}, options = {}) {
    assertCollegeId(collegeId);
    return this.updateMany({ ...filter, college: collegeId }, stripCollege(update), options);
  };

  // Aggregations do NOT auto-cast strings to ObjectId, so the tenant $match
  // is built with an explicit ObjectId and ALWAYS placed first in the pipeline.
  schema.statics.scopedAggregate = function scopedAggregate(collegeId, pipeline = []) {
    assertCollegeId(collegeId);
    return this.aggregate([
      { $match: { college: new mongoose.Types.ObjectId(String(collegeId)) } },
      ...pipeline,
    ]);
  };

  schema.statics.scopedCount = function scopedCount(collegeId, filter = {}, options = {}) {
    assertCollegeId(collegeId);
    return this.countDocuments({ ...filter, college: collegeId }, options);
  };
}

function assertCollegeId(collegeId) {
  if (!collegeId) {
    // Fails loudly rather than silently querying without a tenant filter.
    // This is the single most important line in this file: it guarantees a
    // programming mistake upstream (forgetting to resolve req.tenant)
    // cannot degrade into an unscoped, cross-tenant query.
    throw new Error('tenantScope: collegeId is required for every scoped operation');
  }
}

module.exports = { withTenantScope };
