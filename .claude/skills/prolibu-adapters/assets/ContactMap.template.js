'use strict';

// Prolibu Contact -> __NAME__ contact, for DataMapper.mapWithConfig (lib/vendors/prolibu/DataMapper.js).
// Keys are Prolibu field paths (dots for nested fields); values are __NAME__ field names.
// `transforms` are keyed by the __NAME__ field when mapping forward, and by the Prolibu field
// when mapping with `reverse: true`. A transform gets (value, wholeSourceRecord); if it throws,
// the field is silently left out, so keep transforms simple and test them.
// TODO(vendor): replace the right-hand names with the vendor's real field names.

module.exports = {
  firstName: 'first_name',
  lastName: 'last_name',
  email: 'email',
  mobile: 'phone',
  jobTitle: 'job_title',
  'address.city': 'city',
  'address.country': 'country',

  transforms: {
    email: (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value),
  },
};
