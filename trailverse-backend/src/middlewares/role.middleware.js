const AppError = require("../utils/AppError");

/** Solo deja pasar a los usuarios con alguno de los roles indicados. Uso (después de authenticate): soloRoles("USER") */
const soloRoles = (...roles) => (req, res, next) => {
  if (!req.user) return next(AppError.unauthorized("Authentication required"));
  if (!roles.includes(req.user.role)) {
    return next(AppError.forbidden("You do not have permission to access this resource"));
  }
  return next();
};

module.exports = { soloRoles };
