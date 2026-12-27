const errorHandler = (err, _req, res, _next) => {
  console.error("[API Error]:", err.stack || err.message);

  const statusCode = err.statusCode || 500;
  res.status(statusCode).json({
    success: false,
    message: statusCode === 500 ? "Internal Server Error" : err.message,
  });
};

export default errorHandler;
